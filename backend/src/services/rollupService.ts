import { EnergyConsumption, SensorReading, WaterConsumption } from '../models';
import { env } from '../config/env';
import { DAY_MS, HOUR_MS, floorToHour } from '../lib/time';
import { logger } from '../lib/logger';
import { liveState } from './liveState';

interface SensorHour {
  avg: number;
  max: number;
  last: number;
  coverage: number; // fraction of the hour covered by samples (0..1)
}

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/**
 * Aggregates raw SensorReadings of one UTC hour into EnergyConsumption /
 * WaterConsumption documents (idempotent upsert on {building, hourStart}).
 *
 * Only primary sensors (no room) feed the building totals, exactly like the
 * Phase 2 seed aggregation, so sub-meters are never double counted.
 * Energy (kWh) = average power (kW) x fraction of the hour covered by samples.
 */
export async function rollupHour(hourStart: Date): Promise<{ energy: number; water: number }> {
  if (!liveState.isLoaded) await liveState.load();
  const to = new Date(hourStart.getTime() + HOUR_MS);
  const rows = await SensorReading.aggregate<{
    _id: unknown;
    avg: number;
    max: number;
    n: number;
    minTs: Date;
    maxTs: Date;
    last: number;
  }>([
    { $match: { timestamp: { $gte: hourStart, $lt: to } } },
    { $sort: { timestamp: 1 } },
    {
      $group: {
        _id: '$sensor',
        avg: { $avg: '$value' },
        max: { $max: '$value' },
        n: { $sum: 1 },
        minTs: { $min: '$timestamp' },
        maxTs: { $max: '$timestamp' },
        last: { $last: '$value' },
      },
    },
  ]);
  if (!rows.length) return { energy: 0, water: 0 };

  type Acc = {
    power?: SensorHour;
    hvac?: SensorHour;
    lighting?: SensorHour;
    solar: SensorHour[];
    occ: number[];
    temp: number[];
    water: SensorHour[];
    tank?: number;
  };
  const byBuilding = new Map<string, Acc>();
  for (const r of rows) {
    const meta = liveState.sensorById(String(r._id));
    if (!meta) continue;
    const spanMs = r.maxTs.getTime() - r.minTs.getTime();
    const coverage = r.n >= 2 ? Math.min(1, ((spanMs * r.n) / (r.n - 1)) / HOUR_MS) : 0;
    const sh: SensorHour = { avg: r.avg, max: r.max, last: r.last, coverage };
    const acc = byBuilding.get(meta.buildingId) ?? { solar: [], occ: [], temp: [], water: [] };
    byBuilding.set(meta.buildingId, acc);
    switch (meta.category) {
      case 'energy_meter':
        if (meta.isPrimary) acc.power = sh;
        break;
      case 'hvac':
        if (meta.isPrimary) acc.hvac = sh;
        break;
      case 'lighting':
        if (meta.isPrimary) acc.lighting = sh;
        break;
      case 'solar_inverter':
        acc.solar.push(sh);
        break;
      case 'occupancy':
        acc.occ.push(r.avg);
        break;
      case 'temperature':
        acc.temp.push(r.avg);
        break;
      case 'water_flow':
        acc.water.push(sh);
        break;
      case 'water_tank_level':
        acc.tank = r.last;
        break;
      default:
        break;
    }
  }

  const energyOps: Record<string, unknown>[] = [];
  const waterOps: Record<string, unknown>[] = [];
  for (const [buildingId, a] of byBuilding) {
    if (a.power && a.power.coverage > 0) {
      const cov = a.power.coverage;
      const totalKwh = a.power.avg * cov;
      const solar = a.solar.reduce((s, x) => s + x.avg, 0) * cov;
      const grid = Math.max(totalKwh - solar, 0);
      energyOps.push({
        updateOne: {
          filter: { building: buildingId, hourStart },
          update: {
            $set: {
              totalKwh: round3(totalKwh),
              avgPowerKw: round3(a.power.avg),
              peakPowerKw: round3(a.power.max),
              hvacKwh: round3((a.hvac?.avg ?? 0) * cov),
              lightingKwh: round3((a.lighting?.avg ?? 0) * cov),
              solarGeneratedKwh: round3(solar),
              gridDrawKwh: round3(grid),
              avgOccupancy: round3(mean(a.occ)),
              avgTemperature: round3(mean(a.temp)),
              costInr: round3(grid * env.electricityRate),
            },
          },
          upsert: true,
        },
      });
    }
    if (a.water.length) {
      const cov = Math.max(...a.water.map((w) => w.coverage));
      if (cov > 0) {
        const avgFlow = a.water.reduce((s, w) => s + w.avg, 0);
        const set: Record<string, number> = {
          totalLiters: round3(avgFlow * 60 * cov),
          avgFlowRateLpm: round3(avgFlow),
          peakFlowRateLpm: round3(a.water.reduce((s, w) => s + w.max, 0)),
        };
        if (a.tank !== undefined) set.tankLevelPct = round3(a.tank);
        waterOps.push({ updateOne: { filter: { building: buildingId, hourStart }, update: { $set: set }, upsert: true } });
      }
    }
  }
  if (energyOps.length) await EnergyConsumption.bulkWrite(energyOps as never[], { ordered: false });
  if (waterOps.length) await WaterConsumption.bulkWrite(waterOps as never[], { ordered: false });
  return { energy: energyOps.length, water: waterOps.length };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Re-aggregates the current and previous hour (cheap; runs every few minutes). */
export async function rollupRecent(): Promise<void> {
  const now = floorToHour(new Date());
  await rollupHour(new Date(now.getTime() - HOUR_MS));
  await rollupHour(now);
}

/**
 * Safety net for the 7-day TTL on raw readings: finds hours in the last 6 days
 * that have no rollup yet and aggregates them, so every hour is rolled up at
 * least a day before MongoDB can expire its raw readings.
 */
export async function backfillMissingRollups(days = 6): Promise<number> {
  const nowHour = floorToHour(new Date());
  const since = new Date(nowHour.getTime() - days * DAY_MS);
  const existing = new Set(
    (await EnergyConsumption.distinct('hourStart', { hourStart: { $gte: since } })).map((d: Date) => d.getTime())
  );
  let filled = 0;
  for (let t = since.getTime(); t < nowHour.getTime() - HOUR_MS; t += HOUR_MS) {
    if (existing.has(t)) continue;
    const r = await rollupHour(new Date(t));
    if (r.energy) filled++;
  }
  if (filled) logger.info(`Rollup backfill: aggregated ${filled} previously missing hour(s)`);
  return filled;
}
