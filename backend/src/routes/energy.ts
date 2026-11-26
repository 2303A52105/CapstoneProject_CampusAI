import { Router } from 'express';
import { z } from 'zod';
import { Anomaly } from '../models';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { DAY_MS, HOUR_MS, floorToHour, round } from '../lib/time';
import { liveState } from '../services/liveState';
import {
  breakdownByBuilding,
  campusHourly,
  dailyTotals,
  runtimeHours,
  totalsBetween,
  waterHourly,
  waterTotalsBetween,
} from '../services/energyService';
import { getWindow } from '../services/analyticsService';
import { bucketLabel } from '../lib/time';

export const energyRouter = Router();
export const waterRouter = Router();
export const resourcesRouter = Router();
for (const r of [energyRouter, waterRouter, resourcesRouter]) r.use(authenticate);

const id24 = z.string().regex(/^[a-f0-9]{24}$/i);
const historyQuery = z.object({
  buildingId: id24.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  hours: z.coerce.number().int().min(1).max(24 * 31).optional(),
  granularity: z.enum(['hour', 'day']).default('hour'),
});

function range(q: z.infer<typeof historyQuery>) {
  const to = q.to ?? new Date(floorToHour(new Date()).getTime() + HOUR_MS);
  const from = q.from ?? new Date(to.getTime() - (q.hours ?? 24) * HOUR_MS);
  return { from, to };
}

energyRouter.get(
  '/current',
  asyncHandler(async (_req, res) => {
    if (!liveState.isLoaded) await liveState.load();
    res.json({ campus: liveState.campus(), buildings: liveState.all() });
  })
);

energyRouter.get(
  '/history',
  validate(historyQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof historyQuery>;
    const { from, to } = range(q);
    const ids = q.buildingId ? [q.buildingId] : undefined;
    const points = q.granularity === 'day' ? await dailyTotals(from, to, ids) : await campusHourly(from, to, ids);
    res.json({ granularity: q.granularity, from, to, buildingId: q.buildingId ?? null, points });
  })
);

energyRouter.get(
  '/breakdown',
  asyncHandler(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 31);
    const to = new Date(floorToHour(new Date()).getTime() + HOUR_MS);
    const from = new Date(to.getTime() - days * DAY_MS);
    const rows = await breakdownByBuilding(from, to);
    const win = await getWindow(7);
    const names = new Map(win.buildings.map((b) => [String(b._id), b]));
    const buildings = rows
      .map((r) => ({ ...r, name: names.get(r.buildingId)?.name ?? '', code: names.get(r.buildingId)?.code ?? '' }))
      .sort((a, b) => b.totalKwh - a.totalKwh);
    const sum = (k: 'hvacKwh' | 'lightingKwh' | 'otherKwh' | 'solarKwh') => round(buildings.reduce((s, b) => s + b[k], 0));
    res.json({
      days,
      buildings,
      categories: [
        { name: 'HVAC', kwh: sum('hvacKwh') },
        { name: 'Lighting', kwh: sum('lightingKwh') },
        { name: 'Other equipment', kwh: sum('otherKwh') },
      ],
      solarKwh: sum('solarKwh'),
    });
  })
);

waterRouter.get(
  '/current',
  asyncHandler(async (_req, res) => {
    if (!liveState.isLoaded) await liveState.load();
    const list = liveState.all().filter((b) => b.hasWater);
    res.json({
      totalFlowLpm: round(list.reduce((s, b) => s + b.waterLpm, 0)),
      buildings: list.map((b) => ({ buildingId: b.buildingId, code: b.code, name: b.name, flowLpm: round(b.waterLpm), tankLevelPct: b.tankLevelPct, updatedAt: b.updatedAt })),
    });
  })
);

waterRouter.get(
  '/history',
  validate(historyQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof historyQuery>;
    const { from, to } = range(q);
    res.json({ from, to, buildingId: q.buildingId ?? null, points: await waterHourly(from, to, q.buildingId) });
  })
);

/** Estimated leakage: night-time (00-06 campus time) water use + open leak anomalies. */
waterRouter.get(
  '/leaks',
  asyncHandler(async (_req, res) => {
    const win = await getWindow(7);
    const perBuilding = win.buildings
      .filter((b) => (win.water.get(String(b._id)) ?? []).length)
      .map((b) => {
        const rows = win.water.get(String(b._id)) ?? [];
        const total = rows.reduce((s, r) => s + r.totalLiters, 0);
        const night = rows.filter((r) => bucketLabel(r.hourStart).hour < 6).reduce((s, r) => s + r.totalLiters, 0);
        const days = Math.max(rows.length / 24, 1);
        return {
          buildingId: String(b._id),
          code: b.code,
          name: b.name,
          litersPerDay: round(total / days),
          nightLitersPerDay: round(night / days),
          nightSharePct: total > 0 ? round((night / total) * 100, 1) : 0,
        };
      });
    const open = await Anomaly.find({ type: 'water_leak_suspected', status: { $in: ['open', 'investigating'] } }).populate('building', 'name code').sort({ detectedAt: -1 }).lean();
    res.json({ perBuilding, openLeakAnomalies: open });
  })
);

resourcesRouter.get(
  '/summary',
  asyncHandler(async (req, res) => {
    if (!liveState.isLoaded) await liveState.load();
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 31);
    const to = new Date(floorToHour(new Date()).getTime() + HOUR_MS);
    const from = new Date(to.getTime() - days * DAY_MS);
    const [energy, water, runtime, daily] = await Promise.all([
      totalsBetween(from, to),
      waterTotalsBetween(from, to),
      runtimeHours(from, to),
      dailyTotals(from, to),
    ]);
    const campus = liveState.campus();
    res.json({
      days,
      electricity: { kwh: energy.totalKwh, gridKwh: energy.gridKwh, peakDemandKw: energy.peakDemandKw, costInr: energy.costInr, liveKw: round(campus.powerKw) },
      water: { liters: water.totalLiters, costInr: water.costInr, peakFlowLpm: water.peakFlowLpm, liveFlowLpm: round(campus.waterLpm) },
      solar: {
        kwh: energy.solarKwh,
        liveKw: round(campus.solarKw),
        contributionPct: energy.totalKwh > 0 ? round((energy.solarKwh / energy.totalKwh) * 100, 1) : 0,
        liveCoveragePct: round(campus.solarCoveragePct, 1),
      },
      hvac: { kwh: energy.hvacKwh, liveKw: round(campus.hvacKw), runtimeBuildingHours: runtime.hvacBuildingHours },
      lighting: { kwh: energy.lightingKwh, liveKw: round(campus.lightingKw), runtimeBuildingHours: runtime.lightingBuildingHours },
      daily,
    });
  })
);
