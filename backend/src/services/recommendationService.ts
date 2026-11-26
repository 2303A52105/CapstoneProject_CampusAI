import { Types } from 'mongoose';
import { Building, Recommendation } from '../models';
import { IAnomaly } from '../models/Anomaly';
import { env } from '../config/env';
import { round } from '../lib/time';
import { mlRequest } from './mlClient';
import { realtime } from './realtime';

/** Hours per day an anomalous condition is assumed to persist if left unfixed (stated in each reason). */
const ASSUMED_HOURS_PER_DAY: Record<string, number> = {
  hvac_waste: 3,
  lighting_waste: 8,
  high_energy_usage: 3,
  occupancy_mismatch: 3,
  water_leak_suspected: 3,
  solar_underperformance: 4,
};

/**
 * Builds a Recommendation directly from a detected anomaly. Savings assume the
 * excess (observed - expected) would otherwise recur for the stated number of
 * hours per day; this is an estimate, and the reason text says so.
 */
export async function createRecommendationForAnomaly(anomaly: IAnomaly, buildingName: string) {
  const hours = ASSUMED_HOURS_PER_DAY[anomaly.type] ?? 3;
  const excess = Math.max(anomaly.observedValue - anomaly.expectedValue, 0);
  let kwhPerDay = 0;
  let costPerDay = 0;
  let title = '';
  let difficulty: 'easy' | 'moderate' | 'hard' = 'moderate';
  switch (anomaly.type) {
    case 'hvac_waste':
      kwhPerDay = excess * hours;
      title = `Reduce HVAC operation in ${buildingName}`;
      difficulty = 'easy';
      break;
    case 'lighting_waste':
      kwhPerDay = excess * hours;
      title = `Turn off unused lighting in ${buildingName}`;
      difficulty = 'easy';
      break;
    case 'high_energy_usage':
    case 'occupancy_mismatch':
      kwhPerDay = excess * hours;
      title = `Investigate excess electricity demand in ${buildingName}`;
      break;
    case 'water_leak_suspected': {
      const litersPerDay = excess * 60 * hours;
      costPerDay = (litersPerDay / 1000) * env.waterRatePerKl;
      title = `Inspect pipeline for leakage in ${buildingName}`;
      break;
    }
    case 'solar_underperformance':
      kwhPerDay = Math.max(anomaly.expectedValue - anomaly.observedValue, 0) * hours;
      title = `Service solar array in ${buildingName}`;
      break;
  }
  if (anomaly.type !== 'water_leak_suspected') costPerDay = kwhPerDay * env.electricityRate;
  const sev = anomaly.severity;
  return Recommendation.create({
    building: anomaly.building,
    sourceAnomaly: anomaly._id,
    title,
    reason: `${anomaly.probableCause} Estimate assumes this excess (${round(excess)} units above normal) would recur about ${hours} h/day if not fixed.`,
    priority: sev === 'critical' || sev === 'high' ? 'high' : sev === 'medium' ? 'medium' : 'low',
    estimatedEnergySavingKwhPerDay: round(kwhPerDay),
    estimatedCostSavingInrPerDay: round(costPerDay),
    estimatedMonthlySavingInr: round(costPerDay * 30),
    estimatedCo2ReductionKgPerMonth: round(kwhPerDay * 30 * env.co2KgPerKwh),
    implementationDifficulty: difficulty,
    confidenceScore: anomaly.detectionMethod === 'rule_based' ? 0.75 : 0.6,
    status: 'pending',
    generatedAt: new Date(),
  });
}

interface MlRecommendation {
  building_code: string;
  title: string;
  reason: string;
  action_type: string;
  priority: 'low' | 'medium' | 'high';
  energy_saving_kwh_per_day: number;
  cost_saving_inr_per_day: number;
  monthly_saving_inr: number;
  co2_reduction_kg_per_month: number;
  difficulty: 'easy' | 'moderate' | 'hard';
  confidence: number;
  score: number;
}

/**
 * Asks the ML service's optimisation engine for data-driven recommendations and
 * stores them. Existing pending optimisation recommendations are refreshed;
 * ones the engine no longer produces are removed; accepted / dismissed /
 * implemented ones are never touched.
 */
export async function generateRecommendations() {
  const res = await mlRequest<{ recommendations: MlRecommendation[]; objective: unknown; generated_at: string }>('/optimize', {
    method: 'POST',
    timeoutMs: 60000,
    body: {
      rate_inr_per_kwh: env.electricityRate,
      water_rate_inr_per_kl: env.waterRatePerKl,
      co2_kg_per_kwh: env.co2KgPerKwh,
    },
  });
  const buildings = await Building.find({}, '_id code').lean();
  const idByCode = new Map(buildings.map((b) => [b.code, b._id as Types.ObjectId]));
  const kept: Types.ObjectId[] = [];
  let created = 0;
  let updated = 0;
  for (const r of res.recommendations) {
    const building = idByCode.get(r.building_code);
    if (!building) continue;
    const fields = {
      reason: r.reason,
      priority: r.priority,
      estimatedEnergySavingKwhPerDay: r.energy_saving_kwh_per_day,
      estimatedCostSavingInrPerDay: r.cost_saving_inr_per_day,
      estimatedMonthlySavingInr: r.monthly_saving_inr,
      estimatedCo2ReductionKgPerMonth: r.co2_reduction_kg_per_month,
      implementationDifficulty: r.difficulty,
      confidenceScore: r.confidence,
      generatedAt: new Date(),
    };
    const existing = await Recommendation.findOne({ building, title: r.title, sourceAnomaly: { $exists: false } });
    if (existing) {
      kept.push(existing._id);
      if (existing.status === 'pending') {
        Object.assign(existing, fields);
        await existing.save();
        updated++;
      }
    } else {
      const doc = await Recommendation.create({ building, title: r.title, status: 'pending', ...fields });
      kept.push(doc._id);
      created++;
    }
  }
  const removed = await Recommendation.deleteMany({
    status: 'pending',
    sourceAnomaly: { $exists: false },
    _id: { $nin: kept },
  });
  realtime.emit('recommendation:updated', { created, updated, removed: removed.deletedCount });
  return { created, updated, removed: removed.deletedCount, objective: res.objective, total: res.recommendations.length };
}
