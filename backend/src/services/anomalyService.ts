import { Types } from 'mongoose';
import { Anomaly, Building, EnergyConsumption, WaterConsumption } from '../models';
import { AnomalySeverity, AnomalyType, IAnomaly } from '../models/Anomaly';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { DAY_MS, bucketLabel, floorToHour, median, percentile, round } from '../lib/time';
import { liveState, BuildingLive } from './liveState';
import { AlertThresholds, getThresholds } from './settingsService';
import { createAlert } from './alertService';
import { mlRequest } from './mlClient';
import { realtime } from './realtime';
import { createRecommendationForAnomaly } from './recommendationService';
import { clearAnalyticsCache } from './analyticsService';

// ---------------------------------------------------------------------------
// Baselines: "what is normal for this building at this hour?"
// ---------------------------------------------------------------------------

interface Baseline {
  /** Number of same-hour, same-day-type samples behind this baseline (more = more trustworthy). */
  n: number;
  /** Highest HVAC level normally seen at this hour on any day (90th percentile) - the upper edge of "normal". */
  hvacHigh: number;
  occ: number;
  power: number;
  hvac: number;
  lighting: number;
  water: number;
  solar: number;
}
interface BuildingBaseline {
  byHourWeekend: Map<string, Baseline>;
  byHour: Map<number, Baseline>;
  occupancyRef: number;
}

let baselineCache: { at: number; data: Map<string, BuildingBaseline> } | null = null;

export function clearBaselineCache() {
  baselineCache = null;
}

function toBaseline(rows: { occ: number; power: number; hvac: number; lighting: number; water: number; solar: number }[]): Baseline {
  return {
    n: rows.length,
    hvacHigh: percentile(rows.map((r) => r.hvac), 90),
    occ: median(rows.map((r) => r.occ)),
    power: median(rows.map((r) => r.power)),
    hvac: median(rows.map((r) => r.hvac)),
    lighting: median(rows.map((r) => r.lighting)),
    water: median(rows.map((r) => r.water)),
    solar: median(rows.map((r) => r.solar)),
  };
}

/** Median profile per (hour-of-day, weekday/weekend) from the last 14 days of hourly rollups (rollups are not subject to the raw-reading TTL). */
export async function getBaselines(): Promise<Map<string, BuildingBaseline>> {
  if (baselineCache && Date.now() - baselineCache.at < 10 * 60_000) return baselineCache.data;
  const from = new Date(Date.now() - 14 * DAY_MS);
  const [energy, water] = await Promise.all([
    EnergyConsumption.find({ hourStart: { $gte: from } }).lean(),
    WaterConsumption.find({ hourStart: { $gte: from } }).lean(),
  ]);
  const waterMap = new Map(water.map((w) => [`${w.building}:${w.hourStart.getTime()}`, w.avgFlowRateLpm]));
  const perBuilding = new Map<string, { hour: number; weekend: boolean; occ: number; row: Omit<Baseline, 'hvacHigh' | 'n'> }[]>();
  for (const e of energy) {
    const label = bucketLabel(e.hourStart);
    const key = String(e.building);
    const list = perBuilding.get(key) ?? [];
    list.push({
      hour: label.hour,
      weekend: label.weekend,
      occ: e.avgOccupancy,
      row: {
        occ: e.avgOccupancy,
        power: e.avgPowerKw,
        hvac: e.hvacKwh,
        lighting: e.lightingKwh,
        water: waterMap.get(`${e.building}:${e.hourStart.getTime()}`) ?? 0,
        solar: e.solarGeneratedKwh,
      },
    });
    perBuilding.set(key, list);
  }
  const data = new Map<string, BuildingBaseline>();
  for (const [id, list] of perBuilding) {
    const byHourWeekend = new Map<string, Baseline>();
    const byHour = new Map<number, Baseline>();
    for (let h = 0; h < 24; h++) {
      const sameHour = list.filter((x) => x.hour === h);
      if (!sameHour.length) continue;
      byHour.set(h, toBaseline(sameHour.map((x) => x.row)));
      const hvacHighAllDays = percentile(sameHour.map((x) => x.row.hvac), 90);
      for (const weekend of [false, true]) {
        const rows = sameHour.filter((x) => x.weekend === weekend);
        if (rows.length >= 1) {
          const b = toBaseline(rows.map((x) => x.row));
          // HVAC varies a lot with the day's weather and a weekend has only ~2 samples per hour,
          // so the "normal upper edge" always considers every day at that hour.
          b.hvacHigh = Math.max(b.hvacHigh, hvacHighAllDays);
          byHourWeekend.set(`${h}:${weekend ? 1 : 0}`, b);
        }
      }
    }
    data.set(id, { byHourWeekend, byHour, occupancyRef: percentile(list.map((x) => x.occ), 90) });
  }
  baselineCache = { at: Date.now(), data };
  return data;
}

/**
 * Baseline for the current hour. Weekday and weekend behave very differently, so a weekend hour is never
 * judged against weekday data: if no sample of the same day type exists yet, there is no baseline (null)
 * and detection is skipped for that hour instead of guessing.
 */
export function baselineFor(b: BuildingBaseline | undefined, now: Date): Baseline | null {
  if (!b) return null;
  const label = bucketLabel(floorToHour(now));
  return b.byHourWeekend.get(`${label.hour}:${label.weekend ? 1 : 0}`) ?? null;
}

// ---------------------------------------------------------------------------
// Rule-based + statistical detection
// ---------------------------------------------------------------------------

export interface Detection {
  buildingId: string;
  type: AnomalyType;
  severity: AnomalySeverity;
  category: 'energy_meter' | 'hvac' | 'lighting' | 'water_flow' | 'solar_inverter';
  observed: number;
  expected: number;
  deviationPct: number;
  cause: string;
  action: string;
  method: IAnomaly['detectionMethod'];
  unit: string;
}

/** % deviation from expected; capped at 999% so near-zero baselines do not produce absurd figures. */
const pct = (obs: number, exp: number, floor: number) => Math.min(999, ((obs - exp) / Math.max(exp, floor)) * 100);

function severityByDeviation(dev: number): AnomalySeverity {
  if (dev >= 150) return 'critical';
  if (dev >= 75) return 'high';
  if (dev >= 40) return 'medium';
  return 'low';
}

/**
 * Evaluates the detection rules for one building's live state against its
 * hour-of-day baseline. Pure function (no I/O) so it is unit-testable.
 */
export function detectForBuilding(
  live: BuildingLive,
  base: Baseline,
  occupancyRef: number,
  t: AlertThresholds
): Detection[] {
  const out: Detection[] = [];
  // With few samples behind the baseline, day-to-day weather/crowd variation looks like an anomaly,
  // so tolerances widen: x1.5 with one sample, x1.25 with 2-3, x1.0 with 4+.
  const slack = base.n >= 4 ? 1 : base.n >= 2 ? 1.25 : 1.5;
  const occFrac = occupancyRef > 0 ? live.occupancy / occupancyRef : 1;
  const lowOcc = occupancyRef > 0 && occFrac < t.lowOccupancyPct / 100;
  const veryLowOcc = occupancyRef > 0 && occFrac < t.lowOccupancyPct / 200;
  const occText = occupancyRef > 0 ? `${Math.round(occFrac * 100)}% of typical peak occupancy` : 'unknown occupancy';

  // 1) HVAC running far above its normal profile, or running while the building is empty
  let hvacDetected = false;
  if (live.hasHVAC && live.hvacKw > 0) {
    // Compare against the upper edge of normal (never the median): HVAC load swings +-50% with weather.
    const hvacRef = Math.max(base.hvac, base.hvacHigh);
    const aboveNormal = live.hvacKw > hvacRef * (1 + 0.4 * slack) && live.hvacKw - hvacRef >= 3;
    // "Empty but running": if this building is normally busy at this hour, HVAC at >=60% of its
    // normal occupied level is waste; if it is normally empty now (night, idle venue), only
    // HVAC well above its usual level (or a few kW from a ~zero baseline) is abnormal.
    const normallyEmpty = occupancyRef > 0 && base.occ < (t.lowOccupancyPct / 100) * occupancyRef;
    const emptyButOn = lowOcc && live.hvacKw > Math.max(2, hvacRef * (normallyEmpty ? 1.25 : 0.7));
    if (aboveNormal || emptyButOn) {
      hvacDetected = true;
      const dev = pct(live.hvacKw, hvacRef, 1);
      const sev: AnomalySeverity =
        live.hvacKw >= 10 && lowOcc ? 'critical' : dev >= 150 || live.hvacKw >= 15 ? 'high' : severityByDeviation(dev);
      out.push({
        buildingId: live.buildingId,
        type: 'hvac_waste',
        severity: sev,
        category: 'hvac',
        observed: round(live.hvacKw),
        expected: round(hvacRef),
        deviationPct: round(dev, 0),
        cause: lowOcc
          ? `HVAC is drawing ${live.hvacKw.toFixed(1)} kW while the building is nearly empty (${occText}).`
          : `HVAC consumption (${live.hvacKw.toFixed(1)} kW) is unusually high relative to occupancy (${occText}).`,
        action: lowOcc
          ? 'Switch off or set back HVAC in unoccupied zones and check the building schedule / BMS override.'
          : 'Inspect the HVAC unit for a fault (stuck compressor, blocked filters, wrong setpoint).',
        method: 'rule_based',
        unit: 'kW',
      });
    }
  }

  // 2) Lighting left on in an empty building
  if (veryLowOcc && live.lightingKw > Math.max(1, base.lighting * 2)) {
    const dev = pct(live.lightingKw, base.lighting, 0.5);
    out.push({
      buildingId: live.buildingId,
      type: 'lighting_waste',
      severity: live.lightingKw > 5 ? 'medium' : 'low',
      category: 'lighting',
      observed: round(live.lightingKw),
      expected: round(base.lighting),
      deviationPct: round(dev, 0),
      cause: `Lighting load is ${live.lightingKw.toFixed(1)} kW while occupancy is only ${occText}.`,
      action: 'Turn off unused lighting and enable occupancy-based lighting controls.',
      method: 'rule_based',
      unit: 'kW',
    });
  }

  // 3) Whole-building electricity far above normal
  // HVAC up to its normal upper edge is not "excess": only the unexplained remainder counts.
  const hvacAllowance = live.hasHVAC ? Math.max(0, Math.min(live.hvacKw, Math.max(base.hvac, base.hvacHigh)) - base.hvac) : 0;
  const expectedPower = base.power + hvacAllowance;
  const excessPower = live.powerKw - expectedPower;
  if (
    live.powerKw > expectedPower * (1 + (t.highEnergyDeviationPct / 100) * slack) &&
    excessPower >= Math.max(3, expectedPower * 0.1)
  ) {
    const excessHvac = live.hvacKw - Math.max(base.hvac, base.hvacHigh);
    const explainedByHvac = hvacDetected && excessHvac >= 0.6 * excessPower;
    if (!explainedByHvac) {
      const dev = pct(live.powerKw, expectedPower, 1);
      out.push({
        buildingId: live.buildingId,
        type: lowOcc ? 'occupancy_mismatch' : 'high_energy_usage',
        severity: severityByDeviation(dev),
        category: 'energy_meter',
        observed: round(live.powerKw),
        expected: round(expectedPower),
        deviationPct: round(dev, 0),
        cause: lowOcc
          ? `Electricity demand is ${dev.toFixed(0)}% above normal while the building is nearly empty (${occText}); equipment may have been left energised.`
          : `Electricity demand is ${dev.toFixed(0)}% above the normal level for this hour.`,
        action: lowOcc
          ? 'Walk the building / check remote switches for equipment left running outside working hours.'
          : 'Identify the load driving the increase (HVAC, lab equipment, workshop machinery) and verify it is intended.',
        method: 'rule_based',
        unit: 'kW',
      });
    }
  }

  // 4) Water flow far above normal -> suspected leak
  if (live.hasWater) {
    // Leak if flow exceeds the multiplier x normal OR normal + a large absolute/relative margin
    // (the second form catches a leak that rides on top of an already-high usage peak).
    const byRatio = base.water * t.waterLeakMultiplier;
    const byExcess = base.water + Math.max(15, 0.6 * base.water);
    if (live.waterLpm > Math.max(3, Math.min(byRatio, byExcess))) {
      const ratio = live.waterLpm / Math.max(base.water, 0.5);
      out.push({
        buildingId: live.buildingId,
        type: 'water_leak_suspected',
        severity: ratio >= 4 ? 'critical' : ratio >= 2.5 ? 'high' : 'medium',
        category: 'water_flow',
        observed: round(live.waterLpm),
        expected: round(base.water),
        deviationPct: round(pct(live.waterLpm, base.water, 0.5), 0),
        cause: `Water flow is ${live.waterLpm.toFixed(1)} L/min against ${base.water.toFixed(1)} L/min normally at this hour - possible pipe leak or stuck valve.`,
        action: 'Inspect the pipeline, tank overflow and water meter; isolate the affected line if flow persists.',
        method: 'rule_based',
        unit: 'L/min',
      });
    }
  }

  // 5) Solar underperformance during peak daylight
  if (live.hasSolar && base.solar > 2) {
    const solarFrac = live.solarKw / base.solar;
    if (solarFrac < t.solarMinPct / 100) {
      out.push({
        buildingId: live.buildingId,
        type: 'solar_underperformance',
        severity: solarFrac < 0.15 ? 'medium' : 'low',
        category: 'solar_inverter',
        observed: round(live.solarKw),
        expected: round(base.solar),
        deviationPct: round(((live.solarKw - base.solar) / base.solar) * 100, 0),
        cause: `Solar output (${live.solarKw.toFixed(1)} kW) is far below the usual ${base.solar.toFixed(1)} kW for this hour.`,
        action: 'Check panels for shading/dirt and the inverter for faults.',
        method: 'rule_based',
        unit: 'kW',
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Detection cycle + persistence
// ---------------------------------------------------------------------------

const lastSeen = new Map<string, number>(); // `${buildingId}:${type}` -> epoch ms
let mlBackoffUntil = 0;
let cycleRunning = false;

const alertLevel = (s: AnomalySeverity) => (s === 'critical' ? 'critical' : s === 'low' ? 'info' : 'warning');

async function persistDetection(d: Detection, buildingName: string, now: Date) {
  const key = `${d.buildingId}:${d.type}`;
  lastSeen.set(key, now.getTime());
  const sensor = liveState.primarySensor(d.buildingId, d.category);
  const existing = await Anomaly.findOne({
    building: d.buildingId,
    type: d.type,
    status: { $in: ['open', 'investigating'] },
    detectedAt: { $gte: new Date(now.getTime() - 6 * 3600_000) },
  });
  if (!existing) {
    // Respect an operator's "ignore" decision for the same condition for a while.
    const ignored = await Anomaly.exists({
      building: d.buildingId,
      type: d.type,
      status: 'ignored',
      detectedAt: { $gte: new Date(now.getTime() - 6 * 3600_000) },
    });
    if (ignored) return null;
  }
  if (existing) {
    // Same ongoing condition: refresh the numbers and escalate severity if it got worse.
    const order: AnomalySeverity[] = ['low', 'medium', 'high', 'critical'];
    existing.observedValue = d.observed;
    existing.deviationPct = d.deviationPct;
    existing.expectedValue = d.expected;
    if (order.indexOf(d.severity) > order.indexOf(existing.severity)) existing.severity = d.severity;
    await existing.save();
    realtime.emit('anomaly:updated', { id: String(existing._id), buildingId: d.buildingId });
    return existing;
  }
  const doc = await Anomaly.create({
    building: d.buildingId,
    sensor: sensor ? new Types.ObjectId(sensor.id) : undefined,
    type: d.type,
    severity: d.severity,
    status: 'open',
    detectedAt: now,
    observedValue: d.observed,
    expectedValue: d.expected,
    deviationPct: d.deviationPct,
    probableCause: d.cause,
    recommendedAction: d.action,
    detectionMethod: d.method,
  });
  await createAlert({
    building: d.buildingId,
    level: alertLevel(d.severity),
    message: `${d.severity === 'critical' ? '🔴' : d.severity === 'low' ? 'ℹ' : '⚠'} ${buildingName}: ${d.cause}`,
    sourceType: 'anomaly',
    sourceId: doc._id,
  });
  await createRecommendationForAnomaly(doc, buildingName).catch((e) => logger.warn('Could not create anomaly recommendation', e));
  const populated = await Anomaly.findById(doc._id).populate('building', 'name code').populate('sensor', 'sensorId category').lean();
  realtime.emit('anomaly:new', populated);
  logger.info(`Anomaly detected: ${buildingName} / ${d.type} / ${d.severity} (obs ${d.observed} vs exp ${d.expected} ${d.unit})`);
  return doc;
}

/** Marks open anomalies as resolved once their condition has been absent for a while. */
async function autoResolve(now: Date) {
  const open = await Anomaly.find({ status: 'open' });
  for (const a of open) {
    const key = `${a.building}:${a.type}`;
    if (!lastSeen.has(key)) {
      lastSeen.set(key, now.getTime()); // grace period: start the clock after a restart
      continue;
    }
    const seen = lastSeen.get(key)!;
    if (now.getTime() - seen > env.autoResolveMinutes * 60_000) {
      a.status = 'resolved';
      a.resolvedAt = now;
      await a.save();
      realtime.emit('anomaly:updated', { id: String(a._id), buildingId: String(a.building), status: 'resolved' });
    }
  }
}

export async function refreshBuildingStatuses() {
  const open = await Anomaly.find({ status: { $in: ['open', 'investigating'] } }, 'building severity').lean();
  const bySev = new Map<string, string[]>();
  for (const a of open) bySev.set(String(a.building), [...(bySev.get(String(a.building)) ?? []), a.severity]);
  const buildings = await Building.find({}, '_id currentStatus').lean();
  const changed: { id: string; status: string }[] = [];
  for (const b of buildings) {
    const sevs = bySev.get(String(b._id)) ?? [];
    const status = sevs.includes('critical') || sevs.filter((s) => s === 'high').length >= 2 ? 'critical' : sevs.length ? 'warning' : 'normal';
    if (status !== b.currentStatus) {
      await Building.updateOne({ _id: b._id }, { $set: { currentStatus: status } });
      changed.push({ id: String(b._id), status });
    }
  }
  if (changed.length) {
    clearAnalyticsCache(); // building list/analytics embed the status; never serve a stale colour
    realtime.emit('building:status', changed);
  }
}

interface MlScoreResult {
  building_code: string;
  is_anomaly: boolean;
  score: number;
  expected_power_kw: number;
  deviation_pct: number;
  z_score: number;
}

/** Runs one detection cycle across all buildings (rules first, ML as a second opinion). */
export async function runDetectionCycle(now = new Date()): Promise<Detection[]> {
  if (cycleRunning) return [];
  cycleRunning = true;
  try {
    if (!liveState.isLoaded) await liveState.load();
    const [baselines, thresholds] = await Promise.all([getBaselines(), getThresholds()]);
    const found: Detection[] = [];
    const fresh: BuildingLive[] = [];
    for (const live of liveState.all()) {
      if (live.isStale) continue;
      fresh.push(live);
      const bb = baselines.get(live.buildingId);
      const base = baselineFor(bb, now);
      if (!bb || !base) continue;
      found.push(...detectForBuilding(live, base, bb.occupancyRef, thresholds));
    }

    // ML second opinion (Isolation Forest + z-score) for buildings the rules did not flag.
    if (fresh.length && Date.now() > mlBackoffUntil) {
      try {
        const res = await mlRequest<{ results: MlScoreResult[] }>('/anomaly/score', {
          method: 'POST',
          timeoutMs: 5000,
          body: {
            states: fresh.map((l) => ({
              building_code: l.code,
              timestamp: now.toISOString(),
              power_kw: l.powerKw,
              hvac_kw: l.hvacKw,
              lighting_kw: l.lightingKw,
              occupancy: l.occupancy,
              temperature: l.temperature,
              water_lpm: l.hasWater ? l.waterLpm : null,
            })),
          },
        });
        const flaggedIds = new Set(found.map((f) => f.buildingId));
        for (const r of res.results) {
          const live = fresh.find((l) => l.code === r.building_code);
          if (!live || !r.is_anomaly || flaggedIds.has(live.buildingId)) continue;
          if (r.deviation_pct < thresholds.highEnergyDeviationPct) continue;
          found.push({
            buildingId: live.buildingId,
            type: 'high_energy_usage',
            severity: severityByDeviation(r.deviation_pct),
            category: 'energy_meter',
            observed: round(live.powerKw),
            expected: round(r.expected_power_kw),
            deviationPct: round(r.deviation_pct, 0),
            cause: `Isolation Forest flagged an unusual operating pattern: ${live.powerKw.toFixed(1)} kW vs ${r.expected_power_kw.toFixed(1)} kW expected (z-score ${r.z_score.toFixed(1)}).`,
            action: 'Review the building schedule and recent equipment changes; compare HVAC, lighting and occupancy for this hour.',
            method: 'isolation_forest',
            unit: 'kW',
          });
        }
      } catch (e) {
        mlBackoffUntil = Date.now() + 60_000;
        logger.debug('ML anomaly scoring unavailable, using rules only', (e as Error).message);
      }
    }

    const names = new Map((await Building.find({}, 'name').lean()).map((b) => [String(b._id), b.name]));
    for (const d of found) await persistDetection(d, names.get(d.buildingId) ?? 'Building', now);
    await autoResolve(now);
    await refreshBuildingStatuses();
    return found;
  } finally {
    cycleRunning = false;
  }
}
