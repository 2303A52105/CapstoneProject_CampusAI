import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { ApiError } from '../lib/errors';
import { DAY_MS, HOUR_MS, floorToHour } from '../lib/time';
import { campusReport, reportToCsv } from '../services/reportService';

const router = Router();
router.use(authenticate);

const query = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

router.get(
  '/campus',
  validate(query, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof query>;
    const to = q.to ?? new Date(floorToHour(new Date()).getTime() + HOUR_MS);
    const from = q.from ?? new Date(to.getTime() - (q.days ?? 7) * DAY_MS);
    if (from >= to) throw ApiError.badRequest('"from" must be earlier than "to"');
    const report = await campusReport(from, to);
    if (q.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="campustwin-report-${from.toISOString().slice(0, 10)}_${to.toISOString().slice(0, 10)}.csv"`);
      return res.send(reportToCsv(report));
    }
    res.json(report);
  })
);

export default router;
