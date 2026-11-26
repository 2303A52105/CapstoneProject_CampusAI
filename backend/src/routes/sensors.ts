import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Building, Room, Sensor } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize, ingestAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { liveState } from '../services/liveState';
import { ingestBodySchema, ingestReadings } from '../services/ingestionService';

const router = Router();

const CATEGORIES = ['energy_meter', 'temperature', 'humidity', 'co2', 'occupancy', 'hvac', 'lighting', 'water_flow', 'water_tank_level', 'solar_inverter'] as const;

/**
 * POST /api/sensors/ingest - the single entry point for sensor data.
 * Used by the IoT simulator and by any real gateway (REST now, MQTT bridge later).
 * Auth: `x-api-key: <SIMULATOR_INGEST_API_KEY>` or a staff Bearer token.
 */
router.post(
  '/ingest',
  ingestAuth,
  validate(ingestBodySchema),
  asyncHandler(async (req, res) => {
    const { readings } = req.body as { readings: Parameters<typeof ingestReadings>[0] };
    const result = await ingestReadings(readings);
    // 207 when part of the batch was rejected so devices can see what to fix.
    res.status(result.rejected.length && !result.accepted ? 422 : result.rejected.length ? 207 : 201).json(result);
  })
);

router.use(authenticate);

const listQuery = z.object({
  buildingId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  category: z.enum(CATEGORIES).optional(),
  active: z.enum(['true', 'false']).optional(),
});

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const filter: Record<string, unknown> = {};
    if (q.buildingId) filter.building = q.buildingId;
    if (q.category) filter.category = q.category;
    if (q.active) filter.isActive = q.active === 'true';
    const sensors = await Sensor.find(filter).populate('building', 'name code').populate('room', 'name').sort({ sensorId: 1 }).lean();
    res.json({
      count: sensors.length,
      sensors: sensors.map((s) => ({ ...s, id: String(s._id), latest: liveState.latestOf(String(s._id)) })),
    });
  })
);

const createBody = z.object({
  sensorId: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9_.-]+$/, 'Letters, digits, - _ . only'),
  buildingId: z.string().regex(/^[a-f0-9]{24}$/i),
  roomId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  category: z.enum(CATEGORIES),
  unit: z.string().trim().min(1).max(20),
  metadata: z.record(z.unknown()).optional(),
});

router.post(
  '/',
  authorize('admin', 'facility_manager'),
  validate(createBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof createBody>;
    if (!(await Building.exists({ _id: b.buildingId }))) throw ApiError.badRequest('buildingId does not exist');
    if (b.roomId) {
      const room = await Room.findById(b.roomId);
      if (!room || String(room.building) !== b.buildingId) throw ApiError.badRequest('roomId does not belong to that building');
    }
    const doc = await Sensor.create({
      sensorId: b.sensorId,
      building: new Types.ObjectId(b.buildingId),
      room: b.roomId ? new Types.ObjectId(b.roomId) : undefined,
      category: b.category,
      unit: b.unit,
      metadata: b.metadata ?? {},
      isActive: true,
    });
    if (!liveState.isLoaded) await liveState.load();
    liveState.registerSensor(doc);
    res.status(201).json({ sensor: doc });
  })
);

const patchBody = z.object({ isActive: z.boolean().optional(), metadata: z.record(z.unknown()).optional(), unit: z.string().trim().min(1).max(20).optional() });

router.patch(
  '/:id',
  authorize('admin', 'facility_manager'),
  validate(patchBody),
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid sensor id');
    const doc = await Sensor.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!doc) throw ApiError.notFound('Sensor not found');
    liveState.registerSensor(doc);
    res.json({ sensor: doc });
  })
);

export default router;
