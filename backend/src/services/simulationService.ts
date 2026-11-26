import { z } from 'zod';
import { Types } from 'mongoose';
import { Simulation } from '../models';
import { env } from '../config/env';
import { bucketLabel, round } from '../lib/time';
import { getWindow, EnergyRow, WaterRow } from './analyticsService';

export const simulationParamsSchema = z.object({
  label: z.string().trim().max(120).optional(),
  hvacReductionPct: z.number().min(0).max(100).optional(),
  lightingReductionPct: z.number().min(0).max(100).optional(),
  solarCapacityIncreasePct: z.number().min(0).max(500).optional(),
  /** Close N minutes earlier every working day (0-240). */
  operatingHoursShiftMin: z.number().min(0).max(240).optional(),
  hostelConsumptionReductionPct: z.number().min(0).max(100).optional(),
  waterConsumptionReductionPct: z.number().min(0).max(100).optional(),
  occupancyChangePct: z.number().min(-50).max(100).optional(),
  targetBuildings: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).optional(),
  save: z.boolean().optional(),
});
export type SimulationParams = z.infer<typeof simulationParamsSchema>;

/** Elasticity of each load category to an occupancy change (documented assumption). */
export const OCCUPANCY_ELASTICITY = { hvac: 0.5, lighting: 0.4, other: 0.3, water: 0.7 } as const;

interface BuildingBaseline {
  hvac: number;
  lighting: number;
  other: number;
  solar: number;
  water: number;
  /** Mean weekday HVAC+lighting kWh for each campus hour of day (for the operating-hours model). */
  tailProfile: number[];
  hvacShareInTail: number;
}

export function baselinePerDay(energy: EnergyRow[], water: WaterRow[]): BuildingBaseline {
  const days = Math.max(energy.length / 24, 1);
  const sum = (f: (r: EnergyRow) => number) => energy.reduce((s, r) => s + f(r), 0) / days;
  const hvac = sum((r) => r.hvacKwh);
  const lighting = sum((r) => r.lightingKwh);
  const total = sum((r) => r.totalKwh);
  const waterDays = Math.max(water.length / 24, 1);
  const weekdayRows = energy.filter((r) => !bucketLabel(r.hourStart).weekend);
  const tail = Array.from({ length: 24 }, (_, h) => {
    const rows = weekdayRows.filter((r) => bucketLabel(r.hourStart).hour === h);
    return rows.length ? rows.reduce((s, r) => s + r.hvacKwh + r.lightingKwh, 0) / rows.length : 0;
  });
  const hvacShare = hvac + lighting > 0 ? hvac / (hvac + lighting) : 0.5;
  return {
    hvac,
    lighting,
    other: Math.max(total - hvac - lighting, 0),
    solar: sum((r) => r.solarGeneratedKwh),
    water: water.reduce((s, r) => s + r.totalLiters, 0) / waterDays,
    tailProfile: tail,
    hvacShareInTail: hvacShare,
  };
}

/** kWh/day of HVAC+lighting avoided by closing `minutes` earlier on weekdays (5/7 of days). */
export function operatingHoursSaving(profile: number[], closeTime: string, minutes: number): number {
  if (minutes <= 0) return 0;
  const [h, m] = closeTime.split(':').map(Number);
  let t = h + m / 60;
  let remaining = minutes / 60;
  let saving = 0;
  while (remaining > 1e-9) {
    // never cross an hour boundary within one segment, so each slice uses the right hour's load
    const hourStart = Math.floor(t - 1e-6);
    const seg = Math.min(remaining, t - hourStart);
    const hour = ((hourStart % 24) + 24) % 24;
    saving += profile[hour] * seg;
    t -= seg;
    remaining -= seg;
  }
  return saving * (5 / 7);
}

export interface SimulationResultPayload {
  beforeEnergyKwhPerDay: number;
  beforeCostInrPerDay: number;
  afterEnergyKwhPerDay: number;
  afterCostInrPerDay: number;
  energySavedKwhPerDay: number;
  costSavedInrPerDay: number;
  costSavedInrPerMonth: number;
  co2ReductionKgPerMonth: number;
  energySavedPct: number;
  costSavedPct: number;
  beforeWaterLitersPerDay: number;
  afterWaterLitersPerDay: number;
  waterSavedLitersPerDay: number;
  waterCostSavedInrPerMonth: number;
  breakdown: {
    buildingId: string;
    code: string;
    name: string;
    beforeKwh: number;
    afterKwh: number;
    beforeCostInr: number;
    afterCostInr: number;
  }[];
  assumptions: string[];
}

/**
 * What-If simulation. Baseline = average day over the last 7 days of hourly
 * rollups. "Energy" and "cost" are GRID energy (consumption minus on-site solar),
 * valued at the configured tariff. See docs/ARCHITECTURE.md for the full model.
 */
export async function runSimulation(
  params: SimulationParams,
  userId: string
): Promise<{ id: string | null; label: string; parameters: SimulationParams; result: SimulationResultPayload }> {
  const win = await getWindow(7);
  const target = new Set(params.targetBuildings ?? []);
  const applies = (id: string) => target.size === 0 || target.has(id);

  const hvacCut = (params.hvacReductionPct ?? 0) / 100;
  const lightCut = (params.lightingReductionPct ?? 0) / 100;
  const solarUp = (params.solarCapacityIncreasePct ?? 0) / 100;
  const hostelCut = (params.hostelConsumptionReductionPct ?? 0) / 100;
  const waterCut = (params.waterConsumptionReductionPct ?? 0) / 100;
  const occ = (params.occupancyChangePct ?? 0) / 100;
  const shiftMin = params.operatingHoursShiftMin ?? 0;

  let beforeGrid = 0;
  let afterGrid = 0;
  let beforeWater = 0;
  let afterWater = 0;
  const breakdown: SimulationResultPayload['breakdown'] = [];

  for (const b of win.buildings) {
    const id = String(b._id);
    const energy = win.energy.get(id) ?? [];
    if (!energy.length) continue;
    const base = baselinePerDay(energy, win.water.get(id) ?? []);
    const beforeTotal = base.hvac + base.lighting + base.other;
    const beforeGridB = Math.max(beforeTotal - base.solar, 0);

    let hvac = base.hvac;
    let lighting = base.lighting;
    let other = base.other;
    let solar = base.solar;
    let water = base.water;

    if (applies(id)) {
      hvac *= 1 + OCCUPANCY_ELASTICITY.hvac * occ;
      lighting *= 1 + OCCUPANCY_ELASTICITY.lighting * occ;
      other *= 1 + OCCUPANCY_ELASTICITY.other * occ;
      water *= 1 + OCCUPANCY_ELASTICITY.water * occ;

      if (shiftMin > 0 && b.operatingHours?.end) {
        const saving = Math.min(operatingHoursSaving(base.tailProfile, b.operatingHours.end, shiftMin), hvac + lighting);
        hvac -= saving * base.hvacShareInTail;
        lighting -= saving * (1 - base.hvacShareInTail);
      }
      hvac *= 1 - hvacCut;
      lighting *= 1 - lightCut;
      if (b.type === 'hostel') {
        hvac *= 1 - hostelCut;
        lighting *= 1 - hostelCut;
        other *= 1 - hostelCut;
      }
      if (b.hasSolar) solar *= 1 + solarUp;
      water *= 1 - waterCut;
    }
    const afterTotal = Math.max(hvac, 0) + Math.max(lighting, 0) + Math.max(other, 0);
    const afterGridB = Math.max(afterTotal - solar, 0);
    beforeGrid += beforeGridB;
    afterGrid += afterGridB;
    beforeWater += base.water;
    afterWater += water;
    breakdown.push({
      buildingId: id,
      code: b.code,
      name: b.name,
      beforeKwh: round(beforeGridB),
      afterKwh: round(afterGridB),
      beforeCostInr: round(beforeGridB * env.electricityRate),
      afterCostInr: round(afterGridB * env.electricityRate),
    });
  }

  const beforeCost = beforeGrid * env.electricityRate;
  const afterCost = afterGrid * env.electricityRate;
  const saved = beforeGrid - afterGrid;
  const waterSaved = beforeWater - afterWater;
  const result: SimulationResultPayload = {
    beforeEnergyKwhPerDay: round(beforeGrid),
    beforeCostInrPerDay: round(beforeCost),
    afterEnergyKwhPerDay: round(afterGrid),
    afterCostInrPerDay: round(afterCost),
    energySavedKwhPerDay: round(saved),
    costSavedInrPerDay: round(beforeCost - afterCost),
    costSavedInrPerMonth: round((beforeCost - afterCost) * 30),
    co2ReductionKgPerMonth: round(saved * 30 * env.co2KgPerKwh),
    energySavedPct: beforeGrid > 0 ? round((saved / beforeGrid) * 100, 1) : 0,
    costSavedPct: beforeCost > 0 ? round(((beforeCost - afterCost) / beforeCost) * 100, 1) : 0,
    beforeWaterLitersPerDay: round(beforeWater),
    afterWaterLitersPerDay: round(afterWater),
    waterSavedLitersPerDay: round(waterSaved),
    waterCostSavedInrPerMonth: round((waterSaved / 1000) * env.waterRatePerKl * 30),
    breakdown,
    assumptions: [
      'Baseline is the average day of the last 7 days of hourly rollups.',
      'Energy and cost are grid energy (consumption minus on-site solar) at the configured tariff.',
      `Occupancy change scales HVAC x${OCCUPANCY_ELASTICITY.hvac}, lighting x${OCCUPANCY_ELASTICITY.lighting}, other loads x${OCCUPANCY_ELASTICITY.other}, water x${OCCUPANCY_ELASTICITY.water} (elasticities).`,
      'Closing earlier removes the weekday HVAC+lighting load of the final minutes before closing (applied to 5 of 7 days).',
      'Solar capacity increase only scales buildings that already have solar panels.',
      'Month = 30 days.',
    ],
  };

  const label = params.label || `What-if ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  let id: string | null = null;
  if (params.save !== false) {
    const { save: _save, label: _label, ...stored } = params;
    void _save;
    void _label;
    const doc = await Simulation.create({
      createdBy: new Types.ObjectId(userId),
      label,
      parameters: { ...stored, targetBuildings: stored.targetBuildings?.map((x) => new Types.ObjectId(x)) },
      result,
    });
    id = String(doc._id);
  }
  return { id, label, parameters: params, result };
}
