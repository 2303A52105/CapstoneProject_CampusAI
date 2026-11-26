import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { env } from '../config/env';
import { getThresholds, setThresholds } from '../services/settingsService';
import { clearBaselineCache } from '../services/anomalyService';

const router = Router();
router.use(authenticate);

const thresholdsBody = z
  .object({
    highEnergyDeviationPct: z.number().min(5).max(500),
    lowOccupancyPct: z.number().min(1).max(50),
    waterLeakMultiplier: z.number().min(1.2).max(20),
    solarMinPct: z.number().min(5).max(90),
  })
  .partial();

router.get(
  '/thresholds',
  asyncHandler(async (_req, res) => {
    res.json({ thresholds: await getThresholds() });
  })
);

router.put(
  '/thresholds',
  authorize('admin', 'facility_manager'),
  validate(thresholdsBody),
  asyncHandler(async (req, res) => {
    const thresholds = await setThresholds(req.body, req.user!.id);
    clearBaselineCache();
    res.json({ thresholds });
  })
);

/** Read-only view of the tariff/emission constants the calculations use. */
router.get(
  '/system',
  asyncHandler(async (_req, res) => {
    res.json({
      electricityRateInrPerKwh: env.electricityRate,
      waterRateInrPerKl: env.waterRatePerKl,
      gridCo2KgPerKwh: env.co2KgPerKwh,
      campusUtcOffsetMinutes: env.campusUtcOffsetMinutes,
    });
  })
);

export default router;
