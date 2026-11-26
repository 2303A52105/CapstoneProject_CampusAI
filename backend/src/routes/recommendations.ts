import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Recommendation } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { generateRecommendations } from '../services/recommendationService';
import { realtime } from '../services/realtime';

const router = Router();
router.use(authenticate);

const id24 = z.string().regex(/^[a-f0-9]{24}$/i);
const listQuery = z.object({
  buildingId: id24.optional(),
  status: z.enum(['pending', 'accepted', 'dismissed', 'implemented', 'active']).optional(),
  priority: z.enum(['low', 'medium', 'high']).optional(),
});

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const filter: Record<string, unknown> = {};
    if (q.buildingId) filter.building = q.buildingId;
    if (q.priority) filter.priority = q.priority;
    if (q.status === 'active') filter.status = { $in: ['pending', 'accepted'] };
    else if (q.status) filter.status = q.status;
    const items = await Recommendation.find(filter).populate('building', 'name code').sort({ estimatedMonthlySavingInr: -1 }).lean();
    const active = items.filter((r) => r.status === 'pending' || r.status === 'accepted');
    res.json({
      count: items.length,
      totals: {
        monthlySavingInr: Math.round(active.reduce((s, r) => s + r.estimatedMonthlySavingInr, 0)),
        energySavingKwhPerDay: Math.round(active.reduce((s, r) => s + r.estimatedEnergySavingKwhPerDay, 0) * 10) / 10,
        co2ReductionKgPerMonth: Math.round(active.reduce((s, r) => s + r.estimatedCo2ReductionKgPerMonth, 0)),
      },
      recommendations: items,
    });
  })
);

/** Runs the ML optimisation engine and stores/refreshes its recommendations. */
router.post(
  '/generate',
  authorize('admin', 'facility_manager'),
  asyncHandler(async (_req, res) => {
    res.status(201).json(await generateRecommendations());
  })
);

const patchBody = z.object({ status: z.enum(['pending', 'accepted', 'dismissed', 'implemented']) });

router.patch(
  '/:id',
  authorize('admin', 'facility_manager'),
  validate(patchBody),
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid recommendation id');
    const doc = await Recommendation.findByIdAndUpdate(req.params.id, { $set: { status: (req.body as z.infer<typeof patchBody>).status } }, { new: true });
    if (!doc) throw ApiError.notFound('Recommendation not found');
    realtime.emit('recommendation:updated', { id: String(doc._id), status: doc.status });
    res.json({ recommendation: doc });
  })
);

export default router;
