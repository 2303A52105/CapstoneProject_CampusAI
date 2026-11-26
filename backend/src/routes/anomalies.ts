import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Anomaly } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { DAY_MS } from '../lib/time';
import { realtime } from '../services/realtime';
import { refreshBuildingStatuses } from '../services/anomalyService';

const router = Router();
router.use(authenticate);

const id24 = z.string().regex(/^[a-f0-9]{24}$/i);
const TYPES = ['high_energy_usage', 'hvac_waste', 'lighting_waste', 'water_leak_suspected', 'solar_underperformance', 'occupancy_mismatch'] as const;
const listQuery = z.object({
  severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  buildingId: id24.optional(),
  sensorId: id24.optional(),
  type: z.enum(TYPES).optional(),
  status: z.enum(['open', 'investigating', 'resolved', 'ignored', 'unresolved']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const filter: Record<string, unknown> = {};
    if (q.severity) filter.severity = q.severity;
    if (q.buildingId) filter.building = q.buildingId;
    if (q.sensorId) filter.sensor = q.sensorId;
    if (q.type) filter.type = q.type;
    if (q.status === 'unresolved') filter.status = { $in: ['open', 'investigating'] };
    else if (q.status) filter.status = q.status;
    if (q.from || q.to) filter.detectedAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
    const [items, total] = await Promise.all([
      Anomaly.find(filter)
        .populate('building', 'name code')
        .populate('sensor', 'sensorId category')
        .sort({ detectedAt: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean(),
      Anomaly.countDocuments(filter),
    ]);
    res.json({ total, page: q.page, limit: q.limit, anomalies: items });
  })
);

/** Counts by severity/type/status and a per-day timeline for the chart. */
router.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 60);
    const since = new Date(Date.now() - days * DAY_MS);
    const [bySeverity, byType, byStatus, timeline] = await Promise.all([
      Anomaly.aggregate([{ $match: { detectedAt: { $gte: since } } }, { $group: { _id: '$severity', n: { $sum: 1 } } }]),
      Anomaly.aggregate([{ $match: { detectedAt: { $gte: since } } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
      Anomaly.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      Anomaly.aggregate([
        { $match: { detectedAt: { $gte: since } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$detectedAt' } }, total: { $sum: 1 }, critical: { $sum: { $cond: [{ $eq: ['$severity', 'critical'] }, 1, 0] } }, high: { $sum: { $cond: [{ $eq: ['$severity', 'high'] }, 1, 0] } } } },
        { $sort: { _id: 1 } },
      ]),
    ]);
    const obj = (rows: { _id: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r._id, r.n]));
    res.json({
      days,
      bySeverity: obj(bySeverity),
      byType: obj(byType),
      byStatus: obj(byStatus),
      timeline: timeline.map((t) => ({ day: t._id, total: t.total, critical: t.critical, high: t.high })),
    });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid anomaly id');
    const a = await Anomaly.findById(req.params.id).populate('building', 'name code').populate('sensor', 'sensorId category').lean();
    if (!a) throw ApiError.notFound('Anomaly not found');
    res.json({ anomaly: a });
  })
);

const patchBody = z.object({ status: z.enum(['open', 'investigating', 'resolved', 'ignored']) });

router.patch(
  '/:id',
  authorize('admin', 'facility_manager'),
  validate(patchBody),
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid anomaly id');
    const { status } = req.body as z.infer<typeof patchBody>;
    const a = await Anomaly.findById(req.params.id);
    if (!a) throw ApiError.notFound('Anomaly not found');
    a.status = status;
    if (status === 'resolved' || status === 'ignored') {
      a.resolvedAt = new Date();
      a.resolvedBy = new Types.ObjectId(req.user!.id);
    } else {
      a.resolvedAt = undefined;
      a.resolvedBy = undefined;
    }
    await a.save();
    await refreshBuildingStatuses();
    realtime.emit('anomaly:updated', { id: String(a._id), buildingId: String(a.building), status });
    res.json({ anomaly: a });
  })
);

export default router;
