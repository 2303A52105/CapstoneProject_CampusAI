import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { verifyToken } from '../middleware/auth';
import { liveState } from '../services/liveState';
import { realtime } from '../services/realtime';

/**
 * Socket.IO server. Clients authenticate with their JWT (`auth: { token }`).
 * Server -> client events:
 *   live:update          { ts, buildings[], campus }   every ingested batch (and once on connect)
 *   anomaly:new / anomaly:updated, alert:new, building:status,
 *   prediction:updated, recommendation:updated, efficiency:updated
 */
export function attachSockets(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigins.includes('*') ? true : env.corsOrigins },
  });
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token as string | undefined;
      if (!token) return next(new Error('Authentication required'));
      (socket.data as { user?: unknown }).user = await verifyToken(token);
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });
  io.on('connection', (socket) => {
    logger.debug(`Socket connected: ${socket.id}`);
    socket.emit('live:update', { ts: new Date().toISOString(), buildings: liveState.all(), campus: liveState.campus() });
    socket.on('disconnect', () => logger.debug(`Socket disconnected: ${socket.id}`));
  });
  realtime.attach(io);
  return io;
}
