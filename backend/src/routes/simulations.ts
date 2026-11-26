import { Router } from 'express';
import { Types } from 'mongoose';
import { Simulation } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { runSimulation, simulationParamsSchema, SimulationParams } from '../services/simulationService';

const router = Router();
router.use(authenticate);

/** Run a what-if simulation (and store it unless `save: false`). */
router.post(
  '/',
  authorize('admin', 'facility_manager'),
  validate(simulationParamsSchema),
  asyncHandler(async (req, res) => {
    const out = await runSimulation(req.body as SimulationParams, req.user!.id);
    res.status(201).json(out);
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = req.user!.role === 'admin' ? {} : { createdBy: req.user!.id };
    const items = await Simulation.find(filter).sort({ createdAt: -1 }).limit(50).populate('createdBy', 'name').lean();
    res.json({ simulations: items });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!Types.ObjectId.isValid(req.params.id)) throw ApiError.badRequest('Invalid simulation id');
    const doc = await Simulation.findById(req.params.id).lean();
    if (!doc) throw ApiError.notFound('Simulation not found');
    res.json({ simulation: doc });
  })
);

export default router;
