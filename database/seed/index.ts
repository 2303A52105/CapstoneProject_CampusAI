import { connectDb, disconnectDb } from './config/db';
import BuildingModel from '../../backend/src/models/Building';
import RoomModel from '../../backend/src/models/Room';
import SensorModel from '../../backend/src/models/Sensor';
import SensorReadingModel from '../../backend/src/models/SensorReading';
import { EnergyConsumption, WaterConsumption } from '../../backend/src/models/Consumption';
import AnomalyModel from '../../backend/src/models/Anomaly';
import RecommendationModel from '../../backend/src/models/Recommendation';
import PredictionModel from '../../backend/src/models/Prediction';
import AlertModel from '../../backend/src/models/Alert';
import { CAMPUS } from './data/campusDefinition';
import { generateAllReadings, RawReadingRecord } from './generators/generateReadings';
import { aggregateConsumption } from './generators/aggregateConsumption';
import { ANOMALY_EVENTS } from './lib/anomalies';
import { runValidation, printValidationResults } from './validate';

const READING_INSERT_BATCH_SIZE = 5000;

async function clearOwnedCollections() {
  console.log('[seed] Clearing collections owned by the seed (Building, Room, Sensor, SensorReading, EnergyConsumption, WaterConsumption)');
  console.log('[seed] and DERIVED data that references them (Anomaly, Recommendation, Prediction, Alert) - re-seeding creates new building IDs,');
  console.log('[seed] so leaving these would orphan them...');
  await Promise.all([
    AnomalyModel.deleteMany({}),
    RecommendationModel.deleteMany({}),
    PredictionModel.deleteMany({}),
    AlertModel.deleteMany({}),
    BuildingModel.deleteMany({}),
    RoomModel.deleteMany({}),
    SensorModel.deleteMany({}),
    SensorReadingModel.deleteMany({}),
    EnergyConsumption.deleteMany({}),
    WaterConsumption.deleteMany({}),
  ]);
  console.log('[seed] Cleared. (User, Setting and saved Simulation runs are kept.)');
}

async function insertBuildings(): Promise<Map<string, any>> {
  const codeToId = new Map<string, any>();
  const buildingsWithAnomalies = new Set(ANOMALY_EVENTS.map((e) => e.buildingCode));

  for (const bp of CAMPUS) {
    const hasAnomaly = buildingsWithAnomalies.has(bp.code);
    const doc = await BuildingModel.create({
      name: bp.name,
      code: bp.code,
      type: bp.type,
      floors: bp.floors,
      totalAreaSqm: bp.totalAreaSqm,
      maxOccupancy: bp.maxOccupancy,
      position3D: bp.position3D,
      hasSolar: bp.hasSolar,
      hasHVAC: bp.hasHVAC,
      operatingHours: bp.operatingHours,
      // Reflect the injected anomaly in initial status/score so the digital
      // twin has something interesting to show immediately after seeding.
      currentStatus: hasAnomaly ? 'warning' : 'normal',
      efficiencyScore: hasAnomaly ? 78 : 92,
    });
    codeToId.set(bp.code, doc._id);
  }
  console.log(`[seed] Inserted ${codeToId.size} buildings.`);
  return codeToId;
}

async function insertRooms(buildingIds: Map<string, any>): Promise<Map<string, any>> {
  const key = (buildingCode: string, roomName: string) => `${buildingCode}::${roomName}`;
  const roomKeyToId = new Map<string, any>();
  let count = 0;

  for (const bp of CAMPUS) {
    const buildingId = buildingIds.get(bp.code);
    const docs = bp.rooms.map((r) => ({
      building: buildingId,
      name: r.name,
      floor: r.floor,
      type: r.type,
      areaSqm: r.areaSqm,
      maxCapacity: r.maxCapacity,
      currentOccupancy: 0,
    }));
    const inserted = await RoomModel.insertMany(docs);
    inserted.forEach((doc, i) => {
      roomKeyToId.set(key(bp.code, bp.rooms[i].name), doc._id);
      count++;
    });
  }
  console.log(`[seed] Inserted ${count} rooms.`);
  return roomKeyToId;
}

async function insertSensors(
  buildingIds: Map<string, any>,
  roomIds: Map<string, any>
): Promise<Map<string, any>> {
  const sensorKeyToId = new Map<string, any>(); // "BUILDINGCODE::SUFFIX" -> ObjectId
  let count = 0;

  for (const bp of CAMPUS) {
    const buildingId = buildingIds.get(bp.code);
    const docs = bp.sensors.map((s) => ({
      sensorId: `${bp.code}-${s.suffix}`,
      building: buildingId,
      room: s.roomName ? roomIds.get(`${bp.code}::${s.roomName}`) : undefined,
      category: s.category,
      unit: s.unit,
      isActive: true,
      metadata: s.metadata ?? {},
    }));
    const inserted = await SensorModel.insertMany(docs);
    inserted.forEach((doc, i) => {
      sensorKeyToId.set(`${bp.code}::${bp.sensors[i].suffix}`, doc._id);
      count++;
    });
  }
  console.log(`[seed] Inserted ${count} sensors.`);
  return sensorKeyToId;
}

async function insertReadings(
  records: RawReadingRecord[],
  buildingIds: Map<string, any>,
  sensorIds: Map<string, any>
): Promise<number> {
  const docs = records.map((r) => ({
    sensor: sensorIds.get(`${r.buildingCode}::${r.sensorSuffix}`),
    building: buildingIds.get(r.buildingCode),
    timestamp: r.timestamp,
    value: r.value,
    voltage: r.voltage,
    current: r.current,
    powerFactor: r.powerFactor,
    occupancyCount: r.occupancyCount,
    setpointTemp: r.setpointTemp,
    isOn: r.isOn,
  }));

  let inserted = 0;
  for (let i = 0; i < docs.length; i += READING_INSERT_BATCH_SIZE) {
    const batch = docs.slice(i, i + READING_INSERT_BATCH_SIZE);
    await SensorReadingModel.insertMany(batch, { ordered: false });
    inserted += batch.length;
    process.stdout.write(`\r[seed] Inserting sensor readings... ${inserted}/${docs.length}`);
  }
  process.stdout.write('\n');
  return inserted;
}

async function insertConsumption(
  records: RawReadingRecord[],
  buildingIds: Map<string, any>
): Promise<{ energyCount: number; waterCount: number }> {
  const { energy, water } = aggregateConsumption(records);

  const energyDocs = energy.map((e) => ({
    building: buildingIds.get(e.buildingCode),
    hourStart: e.hourStart,
    totalKwh: e.totalKwh,
    avgPowerKw: e.avgPowerKw,
    peakPowerKw: e.peakPowerKw,
    hvacKwh: e.hvacKwh,
    lightingKwh: e.lightingKwh,
    solarGeneratedKwh: e.solarGeneratedKwh,
    gridDrawKwh: e.gridDrawKwh,
    avgOccupancy: e.avgOccupancy,
    avgTemperature: e.avgTemperature,
    costInr: e.costInr,
  }));
  const waterDocs = water.map((w) => ({
    building: buildingIds.get(w.buildingCode),
    hourStart: w.hourStart,
    totalLiters: w.totalLiters,
    avgFlowRateLpm: w.avgFlowRateLpm,
    peakFlowRateLpm: w.peakFlowRateLpm,
    tankLevelPct: w.tankLevelPct,
  }));

  if (energyDocs.length) await EnergyConsumption.insertMany(energyDocs, { ordered: false });
  if (waterDocs.length) await WaterConsumption.insertMany(waterDocs, { ordered: false });

  console.log(`[seed] Inserted ${energyDocs.length} energy rollups and ${waterDocs.length} water rollups.`);
  return { energyCount: energyDocs.length, waterCount: waterDocs.length };
}

async function main() {
  const startedAt = Date.now();
  console.log('=== CampusTwin AI — Phase 2 Seed ===\n');

  await connectDb();
  await clearOwnedCollections();

  const buildingIds = await insertBuildings();
  const roomIds = await insertRooms(buildingIds);
  const sensorIds = await insertSensors(buildingIds, roomIds);

  console.log('[seed] Generating 7 days of causally-linked historical readings (15-minute resolution)...');
  const endDate = new Date();
  endDate.setUTCMinutes(0, 0, 0); // UTC-hour aligned so rollup buckets are always full (4 samples)
  const records = generateAllReadings(endDate);
  console.log(`[seed] Generated ${records.length} raw readings in memory.`);

  const readingCount = await insertReadings(records, buildingIds, sensorIds);
  const { energyCount, waterCount } = await insertConsumption(records, buildingIds);

  const anomalousSamples = records.filter((r) => r.isAnomalousSample).length;

  console.log('\n[seed] Running post-insert data quality validation...');
  const results = await runValidation();
  const allPassed = printValidationResults(results);

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log('=== Seed summary ===');
  console.log(`Buildings:            ${buildingIds.size}`);
  console.log(`Rooms:                ${roomIds.size}`);
  console.log(`Sensors:              ${sensorIds.size}`);
  console.log(`Sensor readings:      ${readingCount}`);
  console.log(`Energy rollups:       ${energyCount}`);
  console.log(`Water rollups:        ${waterCount}`);
  console.log(`Injected anomaly events: ${ANOMALY_EVENTS.length} (affecting ${anomalousSamples} individual readings)`);
  console.log(`Validation:           ${allPassed ? 'PASSED' : 'FAILED — see above'}`);
  console.log(`Completed in ${durationSec}s.`);

  await disconnectDb();
  process.exit(allPassed ? 0 : 1);
}

main().catch(async (err) => {
  console.error('[seed] Fatal error:', err);
  await disconnectDb().catch(() => {});
  process.exit(1);
});
