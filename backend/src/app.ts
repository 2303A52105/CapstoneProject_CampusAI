import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import { logger } from './lib/logger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import authRoutes from './routes/auth';
import usersRoutes from './routes/users';
import dashboardRoutes from './routes/dashboard';
import buildingRoutes from './routes/buildings';
import sensorRoutes from './routes/sensors';
import { energyRouter, waterRouter, resourcesRouter } from './routes/energy';
import predictionRoutes from './routes/predictions';
import anomalyRoutes from './routes/anomalies';
import recommendationRoutes from './routes/recommendations';
import simulationRoutes from './routes/simulations';
import alertRoutes from './routes/alerts';
import settingsRoutes from './routes/settings';
import reportRoutes from './routes/reports';
import simulatorRoutes from './routes/simulator';
import systemRoutes from './routes/system';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      // Allowed origins get CORS headers; others simply do not (the browser then blocks cross-origin
      // reads). Never throw here - that would turn a CORS mismatch into a confusing HTTP 500.
      // Auth uses Bearer tokens (not cookies), so a foreign origin cannot ride on a user's session.
      origin: (origin, cb) => cb(null, !origin || env.corsOrigins.includes(origin) || env.corsOrigins.includes('*')),
    })
  );
  app.use(express.json({ limit: '2mb' }));

  if (!env.isTest) {
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        if (req.path === '/api/health' || req.path.startsWith('/api/sensors/ingest')) return;
        logger.info(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`);
      });
      next();
    });
  }

  if (env.rateLimitEnabled) {
    app.use('/api/auth/login', rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many login attempts, try again in a minute' } } }));
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 3000, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } } }));
  }

  app.use('/api', systemRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/buildings', buildingRoutes);
  app.use('/api/sensors', sensorRoutes);
  app.use('/api/energy', energyRouter);
  app.use('/api/water', waterRouter);
  app.use('/api/resources', resourcesRouter);
  app.use('/api/predictions', predictionRoutes);
  app.use('/api/anomalies', anomalyRoutes);
  app.use('/api/recommendations', recommendationRoutes);
  app.use('/api/simulations', simulationRoutes);
  app.use('/api/alerts', alertRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/simulator', simulatorRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
