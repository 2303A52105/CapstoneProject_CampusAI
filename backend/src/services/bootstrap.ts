import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { User } from '../models';
import { UserRole } from '../models/User';

export async function ensureIndexes() {
  // Guarantees TTL / unique / compound indexes exist before serving traffic.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}

async function ensureUser(name: string, email: string, password: string, role: UserRole) {
  const existing = await User.findOne({ email });
  if (existing) return false;
  await User.create({ name, email, passwordHash: await bcrypt.hash(password, 10), role, isActive: true });
  logger.info(`Created ${role} user ${email}`);
  return true;
}

/** Creates the admin account (and optional demo users) when they do not exist yet. */
export async function ensureDefaultUsers() {
  await ensureUser('Administrator', env.adminEmail, env.adminPassword, 'admin');
  if (env.seedDemoUsers) {
    await ensureUser('Facility Manager', 'facility@campustwin.local', 'Facility@123', 'facility_manager');
    await ensureUser('Viewer', 'viewer@campustwin.local', 'Viewer@123', 'viewer');
  }
  if (env.isProd && env.adminPassword === 'Admin@123') {
    logger.warn('SECURITY: the default admin password is still in use - set ADMIN_PASSWORD or change it after first login.');
  }
}
