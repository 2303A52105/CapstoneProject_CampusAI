import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { accuracy, ensureForecast, generateForecast, getLatestForecast } from '../services/predictionService';
import { mlRequest } from '../services/mlClient';
import { Prediction } from '../models';

const router = Router();
router.use(authenticate);

const id24 = z.string().regex(/^[a-f0-9]{24}$/i);
const scopeQuery = z.object({
  buildingId: id24.optional(),
  resource: z.enum(['electricity', 'water']).default('electricity'),
  horizon: z.enum(['1h', '6h', '24h', '7d']).default('24h'),
  refresh: z.enum(['true', 'false']).optional(),
});

/** Stored forecast set (history + forecast + confidence interval + model info). 404-free: returns { forecast: null } when none exists. */
router.get(
  '/',
  validate(scopeQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof scopeQuery>;
    const forecast = await getLatestForecast({ resource: q.resource, horizon: q.horizon, buildingId: q.buildingId });
    res.json({ forecast });
  })
);

/** Returns a fresh-enough stored forecast, generating one via the ML service if needed. */
router.get(
  '/forecast',
  validate(scopeQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof scopeQuery>;
    const forecast = await ensureForecast({ resource: q.resource, horizon: q.horizon, buildingId: q.buildingId }, 30 * 60_000, q.refresh === 'true');
    res.json({ forecast });
  })
);

const generateBody = z.object({
  buildingId: id24.optional(),
  resource: z.enum(['electricity', 'water']).default('electricity'),
  horizon: z.enum(['1h', '6h', '24h', '7d']).default('24h'),
});

router.post(
  '/generate',
  authorize('admin', 'facility_manager'),
  validate(generateBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof generateBody>;
    res.status(201).json({ forecast: await generateForecast(b) });
  })
);

router.get(
  '/accuracy',
  validate(scopeQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof scopeQuery>;
    res.json(await accuracy({ resource: q.resource, buildingId: q.buildingId }));
  })
);

router.get(
  '/model',
  asyncHandler(async (_req, res) => {
    res.json(await mlRequest('/models/status'));
  })
);

router.post(
  '/train',
  authorize('admin'),
  asyncHandler(async (_req, res) => {
    const out = await mlRequest('/train', { method: 'POST', body: { resources: ['electricity', 'water', 'anomaly'] }, timeoutMs: 180000 });
    await Prediction.deleteMany({}); // old forecasts came from the previous model
    res.json(out);
  })
);

export default router;
