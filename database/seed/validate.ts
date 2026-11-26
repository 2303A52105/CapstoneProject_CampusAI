import { connectDb, disconnectDb } from './config/db';
import Building from '../../backend/src/models/Building';
import Room from '../../backend/src/models/Room';
import Sensor from '../../backend/src/models/Sensor';
import SensorReading from '../../backend/src/models/SensorReading';
import { EnergyConsumption, WaterConsumption } from '../../backend/src/models/Consumption';
import { CAMPUS } from './data/campusDefinition';
import { campusClock } from './lib/campusTime';

interface ValidationResult {
  label: string;
  passed: boolean;
  detail: string;
}

export async function runValidation(): Promise<ValidationResult[]> {
  const results: ValidationResult[] = [];

  const buildingCount = await Building.countDocuments();
  results.push({
    label: 'Building count matches campus definition',
    passed: buildingCount === CAMPUS.length,
    detail: `expected ${CAMPUS.length}, found ${buildingCount}`,
  });

  const roomCount = await Room.countDocuments();
  const expectedRooms = CAMPUS.reduce((sum, b) => sum + b.rooms.length, 0);
  results.push({
    label: 'Room count matches campus definition (30+)',
    passed: roomCount === expectedRooms && roomCount >= 30,
    detail: `expected ${expectedRooms} (>=30), found ${roomCount}`,
  });

  const sensorCount = await Sensor.countDocuments();
  const expectedSensors = CAMPUS.reduce((sum, b) => sum + b.sensors.length, 0);
  results.push({
    label: 'Sensor count matches campus definition (50+)',
    passed: sensorCount === expectedSensors && sensorCount >= 50,
    detail: `expected ${expectedSensors} (>=50), found ${sensorCount}`,
  });

  // Referential integrity: rooms -> valid building
  const buildingIds = new Set((await Building.find({}, '_id')).map((b) => b._id.toString()));
  const rooms = await Room.find({}, 'building');
  const orphanRooms = rooms.filter((r) => !buildingIds.has(r.building.toString()));
  results.push({
    label: 'All rooms reference a valid building',
    passed: orphanRooms.length === 0,
    detail: `${orphanRooms.length} orphaned room(s)`,
  });

  // Referential integrity: sensors -> valid building (and room, if set)
  const roomIds = new Set((await Room.find({}, '_id')).map((r) => r._id.toString()));
  const sensors = await Sensor.find({}, 'building room');
  const orphanSensorBuilding = sensors.filter((s) => !buildingIds.has(s.building.toString()));
  const orphanSensorRoom = sensors.filter((s) => s.room && !roomIds.has(s.room.toString()));
  results.push({
    label: 'All sensors reference a valid building',
    passed: orphanSensorBuilding.length === 0,
    detail: `${orphanSensorBuilding.length} orphaned sensor(s) (building)`,
  });
  results.push({
    label: 'All sensors with a room reference a valid room',
    passed: orphanSensorRoom.length === 0,
    detail: `${orphanSensorRoom.length} orphaned sensor(s) (room)`,
  });

  // Referential integrity: readings -> valid sensor
  const sensorIds = new Set((await Sensor.find({}, '_id')).map((s) => s._id.toString()));
  const distinctReadingSensors = await SensorReading.distinct('sensor');
  const orphanReadingSensors = distinctReadingSensors.filter((id) => !sensorIds.has(id.toString()));
  results.push({
    label: 'All sensor readings reference a valid sensor',
    passed: orphanReadingSensors.length === 0,
    detail: `${orphanReadingSensors.length} orphaned sensor reference(s) among readings`,
  });

  // Timestamp validity + coverage window
  const readingCount = await SensorReading.countDocuments();
  const [oldest] = await SensorReading.find().sort({ timestamp: 1 }).limit(1);
  const [newest] = await SensorReading.find().sort({ timestamp: -1 }).limit(1);
  const spanDays = oldest && newest
    ? (newest.timestamp.getTime() - oldest.timestamp.getTime()) / (1000 * 60 * 60 * 24)
    : 0;
  results.push({
    label: 'Historical readings span ~7 days',
    passed: spanDays >= 6.5 && spanDays <= 7.5,
    detail: `span = ${spanDays.toFixed(2)} days (${readingCount} readings total)`,
  });

  // Non-negative values (values that should never be negative)
  const negativeValues = await SensorReading.countDocuments({ value: { $lt: 0 } });
  results.push({
    label: 'No negative sensor reading values',
    passed: negativeValues === 0,
    detail: `${negativeValues} negative value(s)`,
  });

  const negativeConsumption = await EnergyConsumption.countDocuments({
    $or: [{ totalKwh: { $lt: 0 } }, { costInr: { $lt: 0 } }],
  });
  results.push({
    label: 'No negative energy consumption/cost values',
    passed: negativeConsumption === 0,
    detail: `${negativeConsumption} negative record(s)`,
  });

  const negativeWater = await WaterConsumption.countDocuments({ totalLiters: { $lt: 0 } });
  results.push({
    label: 'No negative water consumption values',
    passed: negativeWater === 0,
    detail: `${negativeWater} negative record(s)`,
  });

  // Realistic value ranges per sensor category (H: "readings fall within realistic ranges")
  const RANGES: Record<string, [number, number]> = {
    energy_meter: [0, 150],
    hvac: [0, 60],
    lighting: [0, 30],
    temperature: [15, 45],
    humidity: [20, 100],
    co2: [300, 2000],
    occupancy: [0, 1000],
    water_flow: [0, 100],
    water_tank_level: [0, 100],
    solar_inverter: [0, 20],
  };
  const sensorDocs = await Sensor.find({}, 'category');
  const categoryBySensor = new Map(sensorDocs.map((s) => [s._id.toString(), s.category as string]));
  let outOfRange = 0;
  for (const [category, [lo, hi]] of Object.entries(RANGES)) {
    const ids = sensorDocs.filter((s) => s.category === category).map((s) => s._id);
    if (!ids.length) continue;
    outOfRange += await SensorReading.countDocuments({
      sensor: { $in: ids },
      $or: [{ value: { $lt: lo } }, { value: { $gt: hi } }],
    });
  }
  results.push({
    label: 'All readings fall within realistic per-category ranges',
    passed: outOfRange === 0,
    detail: `${outOfRange} out-of-range reading(s)`,
  });

  // Anomaly rate: for each building's main energy meter, flag readings that are
  // far above that meter's own median for the same campus-local hour of day.
  // Independent of the injected-event list, so it genuinely checks the data.
  const mainMeters = await Sensor.find({ category: 'energy_meter', room: { $exists: false } }, '_id');
  let meterReadings = 0;
  let outliers = 0;
  for (const meter of mainMeters) {
    const readings = await SensorReading.find({ sensor: meter._id }, 'timestamp value').lean();
    const byHour = new Map<number, number[]>();
    for (const r of readings) {
      const h = campusClock(r.timestamp).hour;
      byHour.set(h, [...(byHour.get(h) ?? []), r.value]);
    }
    const median = (arr: number[]) => {
      const sorted = [...arr].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const medians = new Map([...byHour].map(([h, vals]) => [h, median(vals)]));
    for (const r of readings) {
      meterReadings++;
      const m = medians.get(campusClock(r.timestamp).hour) ?? 0;
      if (r.value > m * 1.6 && r.value > m + 4) outliers++;
    }
  }
  const outlierRatio = meterReadings ? outliers / meterReadings : 0;
  results.push({
    label: 'Anomalous-looking energy readings exist but are a small minority (0% < x < 3%)',
    passed: outlierRatio > 0 && outlierRatio < 0.03,
    detail: `${outliers}/${meterReadings} main-meter readings (${(outlierRatio * 100).toFixed(2)}%) are >1.6x their hour-of-day median`,
  });
  void categoryBySensor;

  const energyRollupCount = await EnergyConsumption.countDocuments();
  const waterRollupCount = await WaterConsumption.countDocuments();
  results.push({
    label: 'Consumption rollups were generated',
    passed: energyRollupCount > 0 && waterRollupCount > 0,
    detail: `${energyRollupCount} energy rollups, ${waterRollupCount} water rollups`,
  });

  return results;
}

export function printValidationResults(results: ValidationResult[]): boolean {
  console.log('\n[seed] --- Data quality validation ---');
  let allPassed = true;
  for (const r of results) {
    const icon = r.passed ? '✅' : '❌';
    if (!r.passed) allPassed = false;
    console.log(`${icon} ${r.label} — ${r.detail}`);
  }
  console.log(allPassed ? '[seed] All validation checks passed.\n' : '[seed] Some validation checks FAILED — review above.\n');
  return allPassed;
}

// Allow running standalone: `npm run seed:validate-only`
if (require.main === module) {
  (async () => {
    await connectDb();
    const results = await runValidation();
    const ok = printValidationResults(results);
    await disconnectDb();
    process.exit(ok ? 0 : 1);
  })();
}
