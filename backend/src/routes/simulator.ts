import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { startDemoCompanion, stopDemoCompanion } from '../services/schedulerService';

/**
 * Proxy to the IoT simulator's small control API (start/stop the demo day,
 * inject faults). Keeps the browser talking to one origin and lets us enforce roles.
 */
const router = Router();
router.use(authenticate);

async function forward(path: string, method: 'GET' | 'POST', body?: unknown) {
  let res: Response;
  try {
    res = await fetch(`${env.simulatorUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-api-key': env.ingestApiKey },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw ApiError.unavailable(`IoT simulator is not reachable at ${env.simulatorUrl}. Start it with "npm run dev:simulator".`);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, 'SIMULATOR_ERROR', String(data.error ?? `Simulator returned ${res.status}`));
  return data;
}

router.get(
  '/status',
  asyncHandler(async (_req, res) => {
    res.json(await forward('/control/status', 'GET'));
  })
);

const staff = authorize('admin', 'facility_manager');

router.post(
  '/demo/start',
  staff,
  asyncHandler(async (_req, res) => {
    const out = await forward('/control/demo/start', 'POST', {});
    startDemoCompanion();
    res.json(out);
  })
);

router.post(
  '/demo/stop',
  staff,
  asyncHandler(async (_req, res) => {
    const out = await forward('/control/demo/stop', 'POST', {});
    stopDemoCompanion();
    res.json(out);
  })
);

const injectBody = z.object({
  scenario: z.enum(['hvac_after_hours', 'water_leak', 'high_energy']),
  durationMinutes: z.number().min(1).max(240).default(30),
});

router.post(
  '/inject',
  staff,
  validate(injectBody),
  asyncHandler(async (req, res) => {
    res.json(await forward('/control/inject', 'POST', req.body));
  })
);

router.post(
  '/clear',
  staff,
  asyncHandler(async (_req, res) => {
    res.json(await forward('/control/clear', 'POST', {}));
  })
);

export default router;
