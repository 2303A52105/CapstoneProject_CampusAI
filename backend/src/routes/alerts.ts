import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Alert } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';

const router = Router();
router.use(authenticate);

const listQuery = z.object({
  unread: z.enum(['true', 'false']).optional(),
  level: z.enum(['info', 'warning', 'critical']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const filter: Record<string, unknown> = {};
    if (q.unread === 'true') filter.isRead = false;
    if (q.level) filter.level = q.level;
    const [alerts, unread] = await Promise.all([
      Alert.find(filter).populate('building', 'name code').sort({ createdAt: -1 }).limit(q.limit).lean(),
      Alert.countDocuments({ isRead: false }),
    ]);
    res.json({ unread, alerts });
  })
);

router.post(
  '/read-all',
  asyncHandler(async (_req, res) => {
    const r = await Alert.updateMany({ isRead: false }, { $set: { isRead: true } });
    res.json({ updated: r.modifiedCount });
  })
);

router.patch(
  '/:id/read',
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid alert id');
    const doc = await Alert.findByIdAndUpdate(req.params.id, { $set: { isRead: true } }, { new: true });
    if (!doc) throw ApiError.notFound('Alert not found');
    res.json({ alert: doc });
  })
);

export default router;
