import { CAMPUS } from '../data/campusDefinition';
import { RawReadingRecord, INTERVAL_MINUTES } from './generateReadings';
import { env } from '../config/env';

export interface EnergyRollupRecord {
  buildingCode: string;
  hourStart: Date;
  totalKwh: number;
  avgPowerKw: number;
  peakPowerKw: number;
  hvacKwh: number;
  lightingKwh: number;
  solarGeneratedKwh: number;
  gridDrawKwh: number;
  avgOccupancy: number;
  avgTemperature: number;
  costInr: number;
}

export interface WaterRollupRecord {
  buildingCode: string;
  hourStart: Date;
  totalLiters: number;
  avgFlowRateLpm: number;
  peakFlowRateLpm: number;
  tankLevelPct?: number;
}

function hourKey(date: Date): string {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

/**
 * Groups raw readings by (building, hour) and computes rollups directly from
 * the same values that were written to SensorReading — this is what
 * guarantees consumption numbers can never drift from the sensor data.
 * Only "primary" sensors (the ones without a roomName, e.g. ENERGY-01,
 * HVAC-01, LIGHT-01) are summed into the building total, so secondary
 * sub-meters aren't double-counted.
 */
export function aggregateConsumption(records: RawReadingRecord[]): {
  energy: EnergyRollupRecord[];
  water: WaterRollupRecord[];
} {
  const buildingByCode = new Map(CAMPUS.map((b) => [b.code, b]));

  // bucket: buildingCode -> hourKey -> accumulator
  const energyBuckets = new Map<string, Map<string, any>>();
  const waterBuckets = new Map<string, Map<string, any>>();

  for (const rec of records) {
    const building = buildingByCode.get(rec.buildingCode);
    if (!building) continue;
    const isPrimary = !building.sensors.find((s) => s.suffix === rec.sensorSuffix)?.roomName;
    const hKey = hourKey(rec.timestamp);
    const energyMap = energyBuckets.get(rec.buildingCode) ?? new Map();
    energyBuckets.set(rec.buildingCode, energyMap);
    const waterMap = waterBuckets.get(rec.buildingCode) ?? new Map();
    waterBuckets.set(rec.buildingCode, waterMap);

    if (!energyMap.has(hKey)) {
      energyMap.set(hKey, {
        powerSamples: [] as number[],
        hvacKwh: 0,
        lightingKwh: 0,
        solarKwh: 0,
        occupancySamples: [] as number[],
        tempSamples: [] as number[],
      });
    }
    const eAcc = energyMap.get(hKey);

    if (!waterMap.has(hKey)) {
      waterMap.set(hKey, { flowSamples: [] as number[], totalLiters: 0, lastTankPct: undefined as number | undefined });
    }
    const wAcc = waterMap.get(hKey);

    const intervalHours = INTERVAL_MINUTES / 60;

    if (rec.category === 'energy_meter' && isPrimary) {
      eAcc.powerSamples.push(rec.value);
    }
    if (rec.category === 'hvac' && isPrimary) {
      eAcc.hvacKwh += rec.value * intervalHours;
    }
    if (rec.category === 'lighting' && isPrimary) {
      eAcc.lightingKwh += rec.value * intervalHours;
    }
    if (rec.category === 'solar_inverter') {
      eAcc.solarKwh += rec.value * intervalHours;
    }
    if (rec.category === 'occupancy') {
      eAcc.occupancySamples.push(rec.value);
    }
    if (rec.category === 'temperature') {
      eAcc.tempSamples.push(rec.value);
    }
    if (rec.category === 'water_flow') {
      wAcc.flowSamples.push(rec.value);
      wAcc.totalLiters += rec.value * INTERVAL_MINUTES;
    }
    if (rec.category === 'water_tank_level') {
      wAcc.lastTankPct = rec.value; // readings are chronological, so last write wins
    }
  }

  const energy: EnergyRollupRecord[] = [];
  for (const [buildingCode, hourMap] of energyBuckets) {
    for (const [hKeyStr, acc] of hourMap) {
      const totalKwh = acc.powerSamples.reduce((s: number, v: number) => s + v * (INTERVAL_MINUTES / 60), 0);
      const avgPowerKw = acc.powerSamples.length
        ? acc.powerSamples.reduce((s: number, v: number) => s + v, 0) / acc.powerSamples.length
        : 0;
      const peakPowerKw = acc.powerSamples.length ? Math.max(...acc.powerSamples) : 0;
      const solarGeneratedKwh = acc.solarKwh;
      const gridDrawKwh = Math.max(totalKwh - solarGeneratedKwh, 0);
      const avgOccupancy = acc.occupancySamples.length
        ? acc.occupancySamples.reduce((s: number, v: number) => s + v, 0) / acc.occupancySamples.length
        : 0;
      const avgTemperature = acc.tempSamples.length
        ? acc.tempSamples.reduce((s: number, v: number) => s + v, 0) / acc.tempSamples.length
        : 0;

      energy.push({
        buildingCode,
        hourStart: new Date(hKeyStr),
        totalKwh: Number(totalKwh.toFixed(3)),
        avgPowerKw: Number(avgPowerKw.toFixed(3)),
        peakPowerKw: Number(peakPowerKw.toFixed(3)),
        hvacKwh: Number(acc.hvacKwh.toFixed(3)),
        lightingKwh: Number(acc.lightingKwh.toFixed(3)),
        solarGeneratedKwh: Number(solarGeneratedKwh.toFixed(3)),
        gridDrawKwh: Number(gridDrawKwh.toFixed(3)),
        avgOccupancy: Number(avgOccupancy.toFixed(1)),
        avgTemperature: Number(avgTemperature.toFixed(1)),
        // Cost is on energy drawn from the grid (consumption minus on-site solar).
        costInr: Number((gridDrawKwh * env.electricityRateInrPerKwh).toFixed(2)),
      });
    }
  }

  const water: WaterRollupRecord[] = [];
  for (const [buildingCode, hourMap] of waterBuckets) {
    for (const [hKeyStr, acc] of hourMap) {
      if (!acc.flowSamples.length && acc.lastTankPct === undefined) continue; // building has no water sensors
      const avgFlowRateLpm = acc.flowSamples.length
        ? acc.flowSamples.reduce((s: number, v: number) => s + v, 0) / acc.flowSamples.length
        : 0;
      const peakFlowRateLpm = acc.flowSamples.length ? Math.max(...acc.flowSamples) : 0;
      water.push({
        buildingCode,
        hourStart: new Date(hKeyStr),
        totalLiters: Number(acc.totalLiters.toFixed(1)),
        avgFlowRateLpm: Number(avgFlowRateLpm.toFixed(2)),
        peakFlowRateLpm: Number(peakFlowRateLpm.toFixed(2)),
        tankLevelPct: acc.lastTankPct !== undefined ? Number(acc.lastTankPct.toFixed(1)) : undefined,
      });
    }
  }

  return { energy, water };
}
