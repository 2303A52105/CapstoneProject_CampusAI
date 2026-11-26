import { Router } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { Anomaly, Building, EnergyConsumption, Recommendation, Room, Sensor, SensorReading } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { computeBuildingAnalytics } from '../services/analyticsService';
import { liveState } from '../services/liveState';
import { HOUR_MS, floorToHour, round } from '../lib/time';
import { campusHourly } from '../services/energyService';

const router = Router();
router.use(authenticate);

const isId = (s: string) => Types.ObjectId.isValid(s);
const BUILDING_TYPES = ['academic', 'cs_block', 'engineering_block', 'library', 'hostel', 'canteen', 'laboratory', 'auditorium', 'parking', 'solar_field', 'water_tank'] as const;
const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');

const buildingBody = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(2).max(12).toUpperCase(),
  type: z.enum(BUILDING_TYPES),
  floors: z.number().int().min(0).max(100).default(1),
  totalAreaSqm: z.number().positive(),
  maxOccupancy: z.number().int().min(0),
  position3D: z.object({ x: z.number(), y: z.number(), z: z.number() }),
  hasSolar: z.boolean().default(false),
  hasHVAC: z.boolean().default(true),
  operatingHours: z.object({ start: timeStr, end: timeStr }).default({ start: '08:00', end: '20:00' }),
});
const buildingPatch = buildingBody.partial().omit({ code: true });

const roomBody = z.object({
  name: z.string().trim().min(1).max(100),
  floor: z.number().int().min(0).default(0),
  type: z.enum(['classroom', 'lab', 'office', 'hostel_room', 'common_area', 'server_room', 'library_hall', 'kitchen']),
  areaSqm: z.number().positive(),
  maxCapacity: z.number().int().min(0),
});

const analyticsQuery = z.object({
  sort: z.enum(['consumption', 'waste', 'efficiency', 'cost', 'name']).default('consumption'),
});

/** List of buildings with live + analytics data (used by the digital twin and ranking views). */
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const list = await computeBuildingAnalytics(7);
    const b3d = new Map((await Building.find({}, 'position3D').lean()).map((b) => [String(b._id), b.position3D]));
    res.json({ buildings: list.map((b) => ({ ...b, position3D: b3d.get(b.id) })) });
  })
);

/** Ranking with sorting: highest consumption / highest waste / lowest efficiency / highest cost. */
router.get(
  '/analytics',
  validate(analyticsQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { sort } = req.query as unknown as z.infer<typeof analyticsQuery>;
    const list = await computeBuildingAnalytics(7);
    const cmp: Record<string, (a: (typeof list)[number], b: (typeof list)[number]) => number> = {
      consumption: (a, b) => b.kwhPerDay - a.kwhPerDay,
      waste: (a, b) => b.wasteKwhPerDay - a.wasteKwhPerDay,
      efficiency: (a, b) => a.efficiencyScore - b.efficiencyScore,
      cost: (a, b) => b.costPerDay - a.costPerDay,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    const sorted = [...list].sort(cmp[sort]).map((b, i) => ({ rank: i + 1, ...b }));
    res.json({ sort, buildings: sorted });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw ApiError.badRequest('Invalid building id');
    const building = await Building.findById(req.params.id).lean();
    if (!building) throw ApiError.notFound('Building not found');
    const id = String(building._id);
    const [analytics, rooms, sensors, anomalies, recs] = await Promise.all([
      computeBuildingAnalytics(7).then((l) => l.find((b) => b.id === id)),
      Room.find({ building: id }).sort({ floor: 1, name: 1 }).lean(),
      Sensor.find({ building: id }).sort({ sensorId: 1 }).lean(),
      Anomaly.find({ building: id, status: { $in: ['open', 'investigating'] } }).sort({ detectedAt: -1 }).limit(20).lean(),
      Recommendation.find({ building: id, status: { $in: ['pending', 'accepted'] } }).sort({ estimatedMonthlySavingInr: -1 }).limit(10).lean(),
    ]);
    const to = new Date(floorToHour(new Date()).getTime() + HOUR_MS);
    const last24 = await campusHourly(new Date(to.getTime() - 24 * HOUR_MS), to, [id]);
    const week = await EnergyConsumption.aggregate([
      { $match: { building: building._id, hourStart: { $gte: new Date(to.getTime() - 7 * 24 * HOUR_MS) } } },
      { $group: { _id: null, kwh: { $sum: '$totalKwh' }, cost: { $sum: '$costInr' } } },
    ]);
    res.json({
      building: { ...building, id },
      analytics,
      rooms,
      sensors: sensors.map((s) => {
        const live = liveState.sensorById(String(s._id));
        return { ...s, id: String(s._id), isPrimary: live?.isPrimary ?? !s.room };
      }),
      anomalies,
      recommendations: recs,
      hourly: last24,
      weeklyKwh: round(week[0]?.kwh ?? 0),
      weeklyCostInr: round(week[0]?.cost ?? 0),
      dailyKwh: analytics?.todayKwh ?? 0,
    });
  })
);

const readingsQuery = z.object({
  sensorId: z.string().optional(),
  category: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  minutes: z.coerce.number().int().min(1).max(60 * 24 * 7).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(500),
});

router.get(
  '/:id/readings',
  validate(readingsQuery, 'query'),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw ApiError.badRequest('Invalid building id');
    const q = req.query as unknown as z.infer<typeof readingsQuery>;
    const sensorFilter: Record<string, unknown> = { building: req.params.id };
    if (q.sensorId) sensorFilter.sensorId = q.sensorId;
    if (q.category) sensorFilter.category = q.category;
    const sensors = await Sensor.find(sensorFilter, '_id sensorId category unit').lean();
    if (!sensors.length) return res.json({ count: 0, readings: [] });
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - (q.minutes ?? 60) * 60_000);
    const readings = await SensorReading.find({ sensor: { $in: sensors.map((s) => s._id) }, timestamp: { $gte: from, $lte: to } })
      .sort({ timestamp: -1 })
      .limit(q.limit)
      .lean();
    const meta = new Map(sensors.map((s) => [String(s._id), s]));
    res.json({
      count: readings.length,
      readings: readings.reverse().map((r) => ({
        sensorId: meta.get(String(r.sensor))?.sensorId,
        category: meta.get(String(r.sensor))?.category,
        unit: meta.get(String(r.sensor))?.unit,
        timestamp: r.timestamp,
        value: r.value,
        isOn: r.isOn,
      })),
    });
  })
);

router.get(
  '/:id/rooms',
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw ApiError.badRequest('Invalid building id');
    res.json({ rooms: await Room.find({ building: req.params.id }).sort({ floor: 1, name: 1 }).lean() });
  })
);

router.post(
  '/',
  authorize('admin', 'facility_manager'),
  validate(buildingBody),
  asyncHandler(async (req, res) => {
    const doc = await Building.create(req.body);
    await liveState.load();
    res.status(201).json({ building: doc });
  })
);

router.patch(
  '/:id',
  authorize('admin', 'facility_manager'),
  validate(buildingPatch),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw ApiError.badRequest('Invalid building id');
    const doc = await Building.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true, runValidators: true });
    if (!doc) throw ApiError.notFound('Building not found');
    res.json({ building: doc });
  })
);

router.delete(
  '/:id',
  authorize('admin'),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id)) throw ApiError.badRequest('Invalid building id');
    if (await Sensor.exists({ building: req.params.id })) {
      throw ApiError.conflict('Remove or reassign this building\'s sensors before deleting it');
    }
    const doc = await Building.findByIdAndDelete(req.params.id);
    if (!doc) throw ApiError.notFound('Building not found');
    await Room.deleteMany({ building: req.params.id });
    res.json({ deleted: true });
  })
);

router.post(
  '/:id/rooms',
  authorize('admin', 'facility_manager'),
  validate(roomBody),
  asyncHandler(async (req, res) => {
    if (!isId(req.params.id) || !(await Building.exists({ _id: req.params.id }))) throw ApiError.notFound('Building not found');
    const room = await Room.create({ ...req.body, building: req.params.id });
    res.status(201).json({ room });
  })
);

export default router;
