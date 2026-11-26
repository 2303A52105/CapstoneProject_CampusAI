import dotenv from 'dotenv';
import path from 'path';

// Load backend/.env first (service-specific overrides), then the repo-root .env.
// dotenv never overrides variables that are already set, so real environment
// variables (Docker, CI) always win.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : d;
};
const bool = (v: string | undefined, d: boolean) =>
  v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const env = {
  nodeEnv,
  isProd: nodeEnv === 'production',
  isTest: nodeEnv === 'test',
  port: num(process.env.BACKEND_PORT ?? process.env.PORT, 4000),
  mongoUri: process.env.MONGO_URI ?? 'mongodb://localhost:27017/campustwin',
  jwtSecret: process.env.JWT_SECRET ?? 'dev_only_insecure_secret_change_me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  mlServiceUrl: (process.env.ML_SERVICE_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
  mlTimeoutMs: num(process.env.ML_TIMEOUT_MS, 20000),
  simulatorUrl: (process.env.SIMULATOR_CONTROL_URL ?? 'http://localhost:4100').replace(/\/$/, ''),
  ingestApiKey: process.env.SIMULATOR_INGEST_API_KEY ?? 'dev_simulator_key',
  electricityRate: num(process.env.ELECTRICITY_RATE_INR_PER_KWH, 8),
  waterRatePerKl: num(process.env.WATER_RATE_INR_PER_KL, 25),
  co2KgPerKwh: num(process.env.GRID_CO2_KG_PER_KWH, 0.82),
  campusUtcOffsetMinutes: num(process.env.CAMPUS_UTC_OFFSET_MINUTES, 330),
  schedulersEnabled: bool(process.env.ENABLE_SCHEDULERS, true),
  rollupIntervalMs: num(process.env.ROLLUP_INTERVAL_MS, 120000),
  anomalyIntervalMs: num(process.env.ANOMALY_INTERVAL_MS, 30000),
  predictionIntervalMs: num(process.env.PREDICTION_INTERVAL_MS, 30 * 60 * 1000),
  autoResolveMinutes: num(process.env.ANOMALY_AUTO_RESOLVE_MINUTES, 15),
  liveStaleSeconds: num(process.env.LIVE_STALE_SECONDS, 120),
  rateLimitEnabled: bool(process.env.RATE_LIMIT_ENABLED, true),
  seedDemoUsers: bool(process.env.SEED_DEMO_USERS, true),
  adminEmail: (process.env.ADMIN_EMAIL ?? 'admin@campustwin.local').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD ?? 'Admin@123',
  logLevel: process.env.LOG_LEVEL ?? (nodeEnv === 'test' ? 'error' : 'info'),
};

// Known placeholder / example secrets must never be accepted in production.
const WEAK_SECRETS = ['dev_only_insecure_secret_change_me', 'change_this_to_a_long_random_string'];
if (env.isProd && (WEAK_SECRETS.includes(env.jwtSecret) || env.jwtSecret.length < 32)) {
  throw new Error(
    'JWT_SECRET must be a strong random value of at least 32 characters when NODE_ENV=production ' +
      '(not a placeholder from .env.example). Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
  );
}
