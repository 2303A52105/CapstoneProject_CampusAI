import dotenv from 'dotenv';
import path from 'path';

// service-level .env first, then the repo-root .env (real env vars always win)
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') }); // when running compiled from dist/simulator/src

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

export const config = {
  targetApi: (process.env.SIMULATOR_TARGET_API ?? 'http://localhost:4000/api/sensors/ingest').replace(/\/$/, ''),
  apiKey: process.env.SIMULATOR_INGEST_API_KEY ?? 'dev_simulator_key',
  tickMs: num(process.env.SIMULATOR_TICK_INTERVAL_MS, 5000),
  controlPort: num(process.env.SIMULATOR_CONTROL_PORT, 4100),
  demoStepMs: num(process.env.SIMULATOR_DEMO_STEP_MS, 2000),
  campusUtcOffsetMinutes: num(process.env.CAMPUS_UTC_OFFSET_MINUTES, 330),
};
