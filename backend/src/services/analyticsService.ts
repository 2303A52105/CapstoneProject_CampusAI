import { Types } from 'mongoose';
import { Anomaly, Building, EnergyConsumption, WaterConsumption } from '../models';
import { DAY_MS, bucketLabel, clamp, mean, percentile, round, startOfCampusDay } from '../lib/time';
import { liveState } from './liveState';
import { getThresholds } from './settingsService';
import { predictedNextHours } from './predictionService';
import { env } from '../config/env';

export interface EnergyRow {
  building: Types.ObjectId;
  hourStart: Date;
  totalKwh: number;
  avgPowerKw: number;
  peakPowerKw: number;
  hvacKwh: number;
  lightingKwh: number;
  solarGeneratedKwh: number;
  gridDrawKwh: number;
  avgOccupancy: number;
  costInr: number;
}
export interface WaterRow {
  building: Types.ObjectId;
  hourStart: Date;
  totalLiters: number;
  avgFlowRateLpm: number;
  peakFlowRateLpm: number;
}
export interface BuildingDoc {
  _id: Types.ObjectId;
  name: string;
  code: string;
  type: string;
  floors: number;
  totalAreaSqm: number;
  maxOccupancy: number;
  hasSolar: boolean;
  hasHVAC: boolean;
  currentStatus: string;
  efficiencyScore: number;
  operatingHours: { start: string; end: string };
}

export interface WindowData {
  from: Date;
  buildings: BuildingDoc[];
  energy: Map<string, EnergyRow[]>;
  water: Map<string, WaterRow[]>;
}

let windowCache: { at: number; days: number; data: WindowData } | null = null;

/** Loads the last N days of hourly rollups grouped by building (cached for 20 s). */
export async function getWindow(days = 7): Promise<WindowData> {
  if (windowCache && windowCache.days === days && Date.now() - windowCache.at < 20_000) return windowCache.data;
  const from = new Date(Date.now() - days * DAY_MS);
  const [buildings, e, w] = await Promise.all([
    Building.find().sort({ name: 1 }).lean() as unknown as Promise<BuildingDoc[]>,
    EnergyConsumption.find({ hourStart: { $gte: from } }).sort({ hourStart: 1 }).lean() as unknown as Promise<EnergyRow[]>,
    WaterConsumption.find({ hourStart: { $gte: from } }).sort({ hourStart: 1 }).lean() as unknown as Promise<WaterRow[]>,
  ]);
  const energy = new Map<string, EnergyRow[]>();
  for (const r of e) energy.set(String(r.building), [...(energy.get(String(r.building)) ?? []), r]);
  const water = new Map<string, WaterRow[]>();
  for (const r of w) water.set(String(r.building), [...(water.get(String(r.building)) ?? []), r]);
  const data = { from, buildings, energy, water };
  windowCache = { at: Date.now(), days, data };
  return data;
}

export function clearAnalyticsCache() {
  windowCache = null;
}

// ---------------------------------------------------------------------------
// Waste estimation
// ---------------------------------------------------------------------------

/** Share of HVAC/lighting energy assumed avoidable when a building is (nearly) empty. */
export const AVOIDABLE_SHARE = 0.85;

export function occupancyReference(rows: EnergyRow[]): number {
  return percentile(rows.map((r) => r.avgOccupancy), 90);
}

export interface WasteEstimate {
  wasteKwh: number;
  wasteKwhPerDay: number;
  wastePct: number;
  hvacWasteKwh: number;
  lightingWasteKwh: number;
  lowOccupancyHours: number;
  hvacLowOccShare: number;
}

/**
 * Estimated avoidable consumption: HVAC and lighting energy used during hours
 * when occupancy was below `lowOccPct`% of the building's typical peak (its
 * 90th-percentile occupancy). 15% of that load is assumed necessary (safety
 * lighting, equipment protection), so 85% is counted as avoidable.
 */
export function estimateWaste(rows: EnergyRow[], lowOccPct: number): WasteEstimate {
  const ref = occupancyReference(rows);
  const total = rows.reduce((s, r) => s + r.totalKwh, 0);
  const days = Math.max(rows.length / 24, 1);
  if (ref <= 0 || !rows.length) {
    return { wasteKwh: 0, wasteKwhPerDay: 0, wastePct: 0, hvacWasteKwh: 0, lightingWasteKwh: 0, lowOccupancyHours: 0, hvacLowOccShare: 0 };
  }
  const thr = (ref * lowOccPct) / 100;
  const low = rows.filter((r) => r.avgOccupancy < thr);
  const hvacLow = low.reduce((s, r) => s + r.hvacKwh, 0);
  const lightLow = low.reduce((s, r) => s + r.lightingKwh, 0);
  const hvacAll = rows.reduce((s, r) => s + r.hvacKwh, 0);
  const waste = (hvacLow + lightLow) * AVOIDABLE_SHARE;
  return {
    wasteKwh: round(waste),
    wasteKwhPerDay: round(waste / days),
    wastePct: total > 0 ? waste / total : 0,
    hvacWasteKwh: round(hvacLow * AVOIDABLE_SHARE),
    lightingWasteKwh: round(lightLow * AVOIDABLE_SHARE),
    lowOccupancyHours: low.length,
    hvacLowOccShare: hvacAll > 0 ? hvacLow / hvacAll : 0,
  };
}

// ---------------------------------------------------------------------------
// Efficiency score
// ---------------------------------------------------------------------------

export interface EfficiencyComponents {
  energy: number | null;
  hvac: number | null;
  water: number | null;
  solar: number | null;
  waste: number;
}
export interface EfficiencyResult {
  score: number;
  components: EfficiencyComponents;
  anomalyPenalty: number;
  wastePct: number;
}

/** Component weights of the overall score (re-normalised over components that apply). */
export const SCORE_WEIGHTS = { energy: 0.3, hvac: 0.25, waste: 0.3, water: 0.15, solar: 0.1 } as const;
const SEVERITY_PENALTY: Record<string, number> = { critical: 5, high: 3, medium: 1.5, low: 0.5 };
const SOLAR_REFERENCE_SUN_HOURS = 7.5; // ideal clear-sky full-power hours per day
const SOLAR_TARGET_RATIO = 0.85;

const lin = (x: number, lo: number, hi: number) => 100 * (1 - clamp((x - lo) / (hi - lo), 0, 1));

export function combineScore(c: EfficiencyComponents, penalty: number): number {
  let tw = 0;
  let ts = 0;
  for (const k of Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]) {
    const v = c[k];
    if (v != null) {
      tw += SCORE_WEIGHTS[k];
      ts += SCORE_WEIGHTS[k] * v;
    }
  }
  return round(clamp((tw ? ts / tw : 0) - penalty, 0, 100), 1);
}

export function anomalyPenaltyFor(severities: string[]): number {
  return Math.min(15, severities.reduce((s, x) => s + (SEVERITY_PENALTY[x] ?? 0), 0));
}

export function computeBuildingComponents(
  energy: EnergyRow[],
  water: WaterRow[],
  solarRatedKw: number,
  lowOccPct: number
): { components: EfficiencyComponents; waste: WasteEstimate } {
  const waste = estimateWaste(energy, lowOccPct);
  const ref = occupancyReference(energy);
  const thr = (ref * lowOccPct) / 100;

  // 1. Energy: idle-load ratio (kW when nearly empty / kW when busy). 0.25 or lower scores 100, 0.85+ scores 0.
  let energyScore = 75;
  if (ref > 0) {
    const idle = energy.filter((r) => r.avgOccupancy < thr).map((r) => r.avgPowerKw);
    const busy = energy.filter((r) => r.avgOccupancy >= 0.5 * ref).map((r) => r.avgPowerKw);
    if (idle.length && busy.length && mean(busy) > 0) energyScore = lin(mean(idle) / mean(busy), 0.25, 0.85);
  }
  // 2. HVAC: share of HVAC energy burned while (nearly) empty. 0% scores 100, 35%+ scores 0.
  const hvacTotal = energy.reduce((s, r) => s + r.hvacKwh, 0);
  const hvacScore = hvacTotal > 1 ? lin(waste.hvacLowOccShare, 0, 0.35) : null;
  // 3. Waste control: avoidable energy as share of total. 0% scores 100, 20%+ scores 0.
  const wasteScore = lin(waste.wastePct, 0, 0.2);
  // 4. Water: night-time (local 00-06) share of water use relative to a flat profile. <=0.3x scores 100, >=1.5x scores 0.
  let waterScore: number | null = null;
  const waterTotal = water.reduce((s, r) => s + r.totalLiters, 0);
  if (waterTotal > 0) {
    const night = water.filter((r) => bucketLabel(r.hourStart).hour < 6).reduce((s, r) => s + r.totalLiters, 0);
    waterScore = lin(night / waterTotal / (6 / 24), 0.3, 1.5);
  }
  // 5. Solar: actual daily yield vs ideal (rated kW x 7.5 sun-hours); 85% of ideal scores 100.
  let solarScore: number | null = null;
  if (solarRatedKw > 0 && energy.length >= 24) {
    const days = energy.length / 24;
    const perDay = energy.reduce((s, r) => s + r.solarGeneratedKwh, 0) / days;
    solarScore = clamp((perDay / (solarRatedKw * SOLAR_REFERENCE_SUN_HOURS) / SOLAR_TARGET_RATIO) * 100, 0, 100);
  }
  return {
    waste,
    components: {
      energy: round(energyScore, 1),
      hvac: hvacScore == null ? null : round(hvacScore, 1),
      water: waterScore == null ? null : round(waterScore, 1),
      solar: solarScore == null ? null : round(solarScore, 1),
      waste: round(wasteScore, 1),
    },
  };
}

function solarRated(buildingId: string): number {
  return liveState
    .allSensors()
    .filter((s) => s.buildingId === buildingId && s.category === 'solar_inverter')
    .reduce((sum, s) => sum + Number(s.metadata?.ratedKw ?? 0), 0);
}

async function openAnomaliesBySeverity(): Promise<Map<string, string[]>> {
  const open = await Anomaly.find({ status: { $in: ['open', 'investigating'] } }, 'building severity').lean();
  const map = new Map<string, string[]>();
  for (const a of open) map.set(String(a.building), [...(map.get(String(a.building)) ?? []), a.severity]);
  return map;
}

export interface BuildingAnalytics {
  id: string;
  code: string;
  name: string;
  type: string;
  floors: number;
  totalAreaSqm: number;
  maxOccupancy: number;
  hasSolar: boolean;
  hasHVAC: boolean;
  status: string;
  live: ReturnType<typeof liveState.snapshot>;
  currentKw: number;
  avgKw: number;
  kwhPerDay: number;
  todayKwh: number;
  costPerDay: number;
  operatingCostTodayInr: number;
  predictedNext24hKwh: number | null;
  occupancy: number;
  efficiencyScore: number;
  efficiencyComponents: EfficiencyComponents;
  openAnomalies: number;
  wasteKwhPerDay: number;
  wasteCostPerDay: number;
  wastePct: number;
  trendPct: number | null;
}

/** Full per-building analytics (used by the ranking page, building pages and efficiency scoring). */
export async function computeBuildingAnalytics(days = 7): Promise<BuildingAnalytics[]> {
  const [win, thresholds, anomalies, predicted] = await Promise.all([
    getWindow(days),
    getThresholds(),
    openAnomaliesBySeverity(),
    predictedNextHours(24),
  ]);
  const dayStart = startOfCampusDay(new Date());
  return win.buildings.map((b) => {
    const id = String(b._id);
    const energy = win.energy.get(id) ?? [];
    const water = win.water.get(id) ?? [];
    const { components, waste } = computeBuildingComponents(energy, water, solarRated(id), thresholds.lowOccupancyPct);
    const penalty = anomalyPenaltyFor(anomalies.get(id) ?? []);
    const live = liveState.snapshot(id);
    const total = energy.reduce((s, r) => s + r.totalKwh, 0);
    const cost = energy.reduce((s, r) => s + r.costInr, 0);
    const spanDays = Math.max(energy.length / 24, 1);
    const today = energy.filter((r) => r.hourStart >= dayStart);
    const last24 = energy.slice(-24).reduce((s, r) => s + r.totalKwh, 0);
    const prev24 = energy.slice(-48, -24).reduce((s, r) => s + r.totalKwh, 0);
    return {
      id,
      code: b.code,
      name: b.name,
      type: b.type,
      floors: b.floors,
      totalAreaSqm: b.totalAreaSqm,
      maxOccupancy: b.maxOccupancy,
      hasSolar: b.hasSolar,
      hasHVAC: b.hasHVAC,
      status: b.currentStatus,
      live,
      currentKw: round(live?.powerKw ?? 0),
      avgKw: round(mean(energy.map((r) => r.avgPowerKw))),
      kwhPerDay: round(total / spanDays),
      todayKwh: round(today.reduce((s, r) => s + r.totalKwh, 0)),
      costPerDay: round(cost / spanDays),
      operatingCostTodayInr: round(today.reduce((s, r) => s + r.costInr, 0)),
      predictedNext24hKwh: predicted.has(id) ? round(predicted.get(id)!) : null,
      occupancy: round(live?.occupancy ?? 0, 1),
      efficiencyScore: combineScore(components, penalty),
      efficiencyComponents: components,
      openAnomalies: (anomalies.get(id) ?? []).length,
      wasteKwhPerDay: waste.wasteKwhPerDay,
      wasteCostPerDay: round(waste.wasteKwhPerDay * env.electricityRate),
      wastePct: round(waste.wastePct * 100, 1),
      trendPct: prev24 > 0 && energy.length >= 48 ? round(((last24 - prev24) / prev24) * 100, 1) : null,
    };
  });
}

export interface CampusEfficiency {
  score: number;
  components: EfficiencyComponents;
  anomalyPenalty: number;
  wastePct: number;
  wasteKwhPerDay: number;
}

/** Campus-wide score: building components weighted by the energy/HVAC/water they represent. */
export async function computeCampusEfficiency(precomputed?: BuildingAnalytics[]): Promise<CampusEfficiency> {
  const list = precomputed ?? (await computeBuildingAnalytics(7));
  const wavg = (pick: (b: BuildingAnalytics) => number | null, weight: (b: BuildingAnalytics) => number) => {
    let tw = 0;
    let ts = 0;
    for (const b of list) {
      const v = pick(b);
      const w = weight(b);
      if (v != null && w > 0) {
        tw += w;
        ts += v * w;
      }
    }
    return tw ? round(ts / tw, 1) : null;
  };
  const kwh = (b: BuildingAnalytics) => b.kwhPerDay;
  const components: EfficiencyComponents = {
    energy: wavg((b) => b.efficiencyComponents.energy, kwh),
    hvac: wavg((b) => b.efficiencyComponents.hvac, kwh),
    water: wavg((b) => b.efficiencyComponents.water, () => 1),
    solar: wavg((b) => b.efficiencyComponents.solar, () => 1),
    waste: wavg((b) => b.efficiencyComponents.waste, kwh) ?? 100,
  };
  const severities = [...(await openAnomaliesBySeverity()).values()].flat();
  const penalty = anomalyPenaltyFor(severities);
  const totalKwh = list.reduce((s, b) => s + b.kwhPerDay, 0);
  const wasteKwh = list.reduce((s, b) => s + b.wasteKwhPerDay, 0);
  return {
    score: combineScore(components, penalty),
    components,
    anomalyPenalty: penalty,
    wastePct: totalKwh > 0 ? round((wasteKwh / totalKwh) * 100, 1) : 0,
    wasteKwhPerDay: round(wasteKwh),
  };
}
