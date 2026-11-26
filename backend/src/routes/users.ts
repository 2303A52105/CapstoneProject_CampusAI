import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models';
import { ApiError } from '../lib/errors';
import { asyncHandler } from '../lib/asyncHandler';
import { authenticate, authorize } from '../middleware/auth';
import { validate } from '../middleware/validate';

const router = Router();
router.use(authenticate, authorize('admin'));

const roleEnum = z.enum(['admin', 'facility_manager', 'viewer']);
const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(200),
  role: roleEnum,
});
const patchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  role: roleEnum.optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(200).optional(),
});

const view = (u: { _id: unknown; name: string; email: string; role: string; isActive: boolean; createdAt: Date }) => ({
  id: String(u._id),
  name: u.name,
  email: u.email,
  role: u.role,
  isActive: u.isActive,
  createdAt: u.createdAt,
});

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const users = await User.find().sort({ createdAt: 1 });
    res.json({ users: users.map(view) });
  })
);

router.post(
  '/',
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof createSchema>;
    if (await User.exists({ email: b.email })) throw ApiError.conflict('A user with this email already exists');
    const user = await User.create({ name: b.name, email: b.email, role: b.role, passwordHash: await bcrypt.hash(b.password, 10) });
    res.status(201).json({ user: view(user) });
  })
);

router.patch(
  '/:id',
  validate(patchSchema),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof patchSchema>;
    const user = await User.findById(req.params.id);
    if (!user) throw ApiError.notFound('User not found');
    if (String(user._id) === req.user!.id && (b.isActive === false || (b.role && b.role !== 'admin'))) {
      throw ApiError.badRequest('You cannot disable or demote your own account');
    }
    if (b.name !== undefined) user.name = b.name;
    if (b.role !== undefined) user.role = b.role;
    if (b.isActive !== undefined) user.isActive = b.isActive;
    if (b.password) user.passwordHash = await bcrypt.hash(b.password, 10);
    await user.save();
    res.json({ user: view(user) });
  })
);

export default router;
