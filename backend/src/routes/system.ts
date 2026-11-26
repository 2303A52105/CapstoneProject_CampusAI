import { Router } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { liveState } from '../services/liveState';
import { mlHealth, mlRequest } from '../services/mlClient';
import { realtime } from '../services/realtime';

const router = Router();

/** Unauthenticated liveness/readiness probe (used by Docker health checks). */
router.get(
  '/health',
  asyncHandler(async (_req, res) => {
    const dbOk = mongoose.connection.readyState === 1;
    const [ml, sim] = await Promise.all([
      mlHealth(),
      fetch(`${env.simulatorUrl}/health`, { signal: AbortSignal.timeout(2000) })
        .then((r) => r.ok)
        .catch(() => false),
    ]);
    const campus = liveState.campus();
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      time: new Date().toISOString(),
      database: dbOk ? 'connected' : 'disconnected',
      mlService: ml.ok ? 'up' : 'down',
      simulator: sim ? 'up' : 'down',
      liveData: { receiving: !campus.isStale, lastUpdate: campus.updatedAt },
      socketClients: realtime.clientCount(),
    });
  })
);

router.get(
  '/ml/status',
  authenticate,
  asyncHandler(async (_req, res) => {
    res.json(await mlRequest('/models/status'));
  })
);

router.post(
  '/ml/anomaly-benchmark',
  authenticate,
  authorize('admin', 'facility_manager'),
  asyncHandler(async (_req, res) => {
    res.json(await mlRequest('/models/evaluate', { method: 'POST', timeoutMs: 120000 }));
  })
);

export default router;
