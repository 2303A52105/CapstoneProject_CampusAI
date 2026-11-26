import { Router } from 'express';
import { Anomaly } from '../models';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate } from '../middleware/auth';
import { HOUR_MS, floorToHour, round, startOfCampusDay } from '../lib/time';
import { env } from '../config/env';
import { liveState } from '../services/liveState';
import { computeBuildingAnalytics, computeCampusEfficiency } from '../services/analyticsService';
import { totalsBetween, waterTotalsBetween } from '../services/energyService';
import { predictedNextHours } from '../services/predictionService';

const router = Router();
router.use(authenticate);

/** Everything the dashboard's KPI cards need in one call. */
router.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    if (!liveState.isLoaded) await liveState.load();
    const now = new Date();
    const dayStart = startOfCampusDay(now);
    const until = new Date(floorToHour(now).getTime() + HOUR_MS);
    const buildings = await computeBuildingAnalytics(7);
    const [today, waterToday, efficiency, openAnomalies, predicted, openBySeverity] = await Promise.all([
      totalsBetween(dayStart, until),
      waterTotalsBetween(dayStart, until),
      computeCampusEfficiency(buildings),
      Anomaly.countDocuments({ status: { $in: ['open', 'investigating'] } }),
      predictedNextHours(24),
      Anomaly.aggregate([{ $match: { status: { $in: ['open', 'investigating'] } } }, { $group: { _id: '$severity', n: { $sum: 1 } } }]),
    ]);
    const live = liveState.campus();
    const predictedTotal = [...predicted.values()].reduce((s, v) => s + v, 0);
    res.json({
      generatedAt: now.toISOString(),
      live: { ...live, isStale: live.isStale },
      kpis: {
        currentPowerKw: round(live.powerKw),
        todayEnergyKwh: today.totalKwh,
        todayCostInr: today.costInr,
        todayWaterLiters: waterToday.totalLiters,
        solarGenerationKw: round(live.solarKw),
        solarCoveragePct: round(live.solarCoveragePct, 1),
        activeAnomalies: openAnomalies,
        predictedNext24hKwh: predicted.size ? round(predictedTotal) : null,
        efficiencyScore: efficiency.score,
        todaySolarKwh: today.solarKwh,
        peakDemandTodayKw: today.peakDemandKw,
      },
      efficiency,
      anomaliesBySeverity: Object.fromEntries(openBySeverity.map((r) => [r._id, r.n])),
      buildings: buildings.map((b) => ({
        id: b.id,
        code: b.code,
        name: b.name,
        type: b.type,
        status: b.status,
        powerKw: b.currentKw,
        occupancy: b.occupancy,
        efficiencyScore: b.efficiencyScore,
        openAnomalies: b.openAnomalies,
      })),
      tariff: { electricityInrPerKwh: env.electricityRate, waterInrPerKl: env.waterRatePerKl },
    });
  })
);

router.get(
  '/efficiency',
  asyncHandler(async (_req, res) => {
    res.json(await computeCampusEfficiency());
  })
);

export default router;
