import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { ApiError } from '../lib/errors';
import { User } from '../models';
import { UserRole } from '../models/User';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

export function signToken(user: { _id: Types.ObjectId | string; role: UserRole }): string {
  return jwt.sign({ sub: String(user._id), role: user.role }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  } as jwt.SignOptions);
}

export async function verifyToken(token: string): Promise<AuthUser> {
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(token, env.jwtSecret) as jwt.JwtPayload;
  } catch {
    throw ApiError.unauthorized('Invalid or expired token');
  }
  const user = await User.findById(payload.sub);
  if (!user || !user.isActive) throw ApiError.unauthorized('User no longer exists or is disabled');
  return { id: String(user._id), email: user.email, name: user.name, role: user.role };
}

function bearer(req: Request): string | undefined {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7) : undefined;
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = bearer(req);
    if (!token) throw ApiError.unauthorized();
    req.user = await verifyToken(token);
    next();
  } catch (e) {
    next(e);
  }
}

export const authorize =
  (...roles: UserRole[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!roles.includes(req.user.role)) return next(ApiError.forbidden());
    next();
  };

/** Sensor ingestion accepts either the shared device API key or a staff JWT. */
export async function ingestAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const key = req.headers['x-api-key'];
    if (typeof key === 'string' && key === env.ingestApiKey) return next();
    const token = bearer(req);
    if (!token) throw ApiError.unauthorized('Provide x-api-key header or a Bearer token');
    const user = await verifyToken(token);
    if (user.role === 'viewer') throw ApiError.forbidden();
    req.user = user;
    next();
  } catch (e) {
    next(e);
  }
}
