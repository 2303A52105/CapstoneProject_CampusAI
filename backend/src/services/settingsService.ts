import { Setting } from '../models';
import { Types } from 'mongoose';

export interface AlertThresholds {
  /** % above the hour-of-day baseline that counts as abnormal electricity use. */
  highEnergyDeviationPct: number;
  /** Occupancy below this % of the building's typical peak counts as "empty / low occupancy". */
  lowOccupancyPct: number;
  /** Water flow above (multiplier x baseline) is treated as a suspected leak. */
  waterLeakMultiplier: number;
  /** Solar output below this % of baseline (in daylight) is flagged as underperformance. */
  solarMinPct: number;
}

export const DEFAULT_THRESHOLDS: AlertThresholds = {
  highEnergyDeviationPct: 35,
  lowOccupancyPct: 10,
  waterLeakMultiplier: 2,
  solarMinPct: 35,
};

const KEY = 'alertThresholds';
let cache: { value: AlertThresholds; at: number } | null = null;

export async function getThresholds(): Promise<AlertThresholds> {
  if (cache && Date.now() - cache.at < 10_000) return cache.value;
  const doc = await Setting.findOne({ key: KEY }).lean();
  const value = { ...DEFAULT_THRESHOLDS, ...((doc?.value as Partial<AlertThresholds>) ?? {}) };
  cache = { value, at: Date.now() };
  return value;
}

export async function setThresholds(patch: Partial<AlertThresholds>, userId?: string): Promise<AlertThresholds> {
  const current = await getThresholds();
  const value = { ...current, ...patch };
  await Setting.findOneAndUpdate(
    { key: KEY },
    { key: KEY, value, updatedBy: userId ? new Types.ObjectId(userId) : undefined },
    { upsert: true, new: true }
  );
  cache = { value, at: Date.now() };
  return value;
}

export function resetSettingsCache() {
  cache = null;
}
