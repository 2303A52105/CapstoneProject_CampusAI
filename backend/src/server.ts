import http from 'http';
import mongoose from 'mongoose';
import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { attachSockets } from './sockets';
import { ensureDefaultUsers, ensureIndexes } from './services/bootstrap';
import { liveState } from './services/liveState';
import { startSchedulers, stopSchedulers } from './services/schedulerService';
import { realtime } from './services/realtime';

async function main() {
  mongoose.set('strictQuery', true);
  let attempt = 0;
  for (;;) {
    try {
      await mongoose.connect(env.mongoUri, { serverSelectionTimeoutMS: 5000 });
      break;
    } catch (e) {
      attempt++;
      if (attempt >= 10) throw e;
      logger.warn(`MongoDB not reachable (attempt ${attempt}/10), retrying in 3s...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  logger.info(`Connected to MongoDB: ${env.mongoUri.replace(/\/\/[^@]*@/, '//***@')}`);

  await ensureIndexes();
  await ensureDefaultUsers();
  await liveState.load();
  logger.info(`Live state loaded: ${liveState.all().length} buildings, ${liveState.allSensors().length} sensors`);

  const app = createApp();
  const server = http.createServer(app);
  const io = attachSockets(server);
  server.listen(env.port, () => logger.info(`CampusTwin AI backend listening on http://localhost:${env.port}`));
  startSchedulers();

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down...`);
    stopSchedulers();
    realtime.detach();
    io.close();
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  logger.error('Fatal startup error', e);
  process.exit(1);
});
