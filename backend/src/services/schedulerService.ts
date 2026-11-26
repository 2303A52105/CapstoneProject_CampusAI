import { Building } from '../models';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { liveState } from './liveState';
import { backfillMissingRollups, rollupRecent } from './rollupService';
import { runDetectionCycle } from './anomalyService';
import { computeBuildingAnalytics, clearAnalyticsCache } from './analyticsService';
import { backfillActuals, pruneOldPredictions, safeGenerateCampusForecast } from './predictionService';
import { generateRecommendations } from './recommendationService';
import { createThrottledAlert } from './alertService';
import { realtime } from './realtime';

const timers: NodeJS.Timeout[] = [];

function every(name: string, ms: number, fn: () => Promise<unknown>, initialDelayMs = 0) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (e) {
      logger.warn(`Scheduled job "${name}" failed: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  };
  timers.push(setTimeout(run, initialDelayMs));
  timers.push(setInterval(run, ms));
}

async function refreshEfficiency() {
  clearAnalyticsCache();
  const list = await computeBuildingAnalytics(7);
  await Building.bulkWrite(
    list.map((b) => ({ updateOne: { filter: { _id: b.id }, update: { $set: { efficiencyScore: b.efficiencyScore } } } })) as never[]
  );
  realtime.emit('efficiency:updated', { at: new Date().toISOString() });
}

async function solarInfoAlert() {
  const c = liveState.campus();
  if (!c.isStale && c.solarKw > 1 && c.solarCoveragePct >= 3) {
    await createThrottledAlert('ℹ Solar generation', 3600_000, {
      level: 'info',
      message: `ℹ Solar generation is currently covering ${c.solarCoveragePct.toFixed(0)}% of campus demand.`,
      sourceType: 'system',
    });
  }
}

export function startSchedulers() {
  if (!env.schedulersEnabled) {
    logger.info('Schedulers disabled (ENABLE_SCHEDULERS=false)');
    return;
  }
  every('rollup', env.rollupIntervalMs, rollupRecent, 5_000);
  every('rollup-backfill', 3600_000, () => backfillMissingRollups(6), 15_000);
  every('anomaly-detection', env.anomalyIntervalMs, () => runDetectionCycle(), 10_000);
  every('efficiency', 5 * 60_000, refreshEfficiency, 20_000);
  every('forecast', env.predictionIntervalMs, safeGenerateCampusForecast, 25_000);
  every('prediction-maintenance', 3600_000, async () => {
    await backfillActuals();
    await pruneOldPredictions(3);
  }, 60_000);
  every('recommendations', 6 * 3600_000, () => generateRecommendations().catch((e) => logger.debug('Recommendation refresh skipped', (e as Error).message)), 45_000);
  every('solar-info-alert', 10 * 60_000, solarInfoAlert, 30_000);
  logger.info('Background schedulers started');
}

export function stopSchedulers() {
  while (timers.length) {
    const t = timers.pop()!;
    clearTimeout(t);
    clearInterval(t);
  }
}

let companion: NodeJS.Timeout | null = null;

/**
 * While a demo day is playing, refresh rollups, forecasts, efficiency and
 * recommendations every 30 s (instead of their normal slow cadence) so the
 * dashboard visibly reacts: "predictions update, recommendations appear".
 */
export function startDemoCompanion(durationMs = 5 * 60_000) {
  stopDemoCompanion();
  const end = Date.now() + durationMs;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await rollupRecent();
      await refreshEfficiency();
      await safeGenerateCampusForecast();
      await generateRecommendations().catch((e) => logger.debug('Demo recommendations skipped', (e as Error).message));
    } catch (e) {
      logger.warn(`Demo companion cycle failed: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), 8_000);
  companion = setInterval(() => {
    if (Date.now() > end) return stopDemoCompanion();
    void run();
  }, 30_000);
}

export function stopDemoCompanion() {
  if (companion) clearInterval(companion);
  companion = null;
}
