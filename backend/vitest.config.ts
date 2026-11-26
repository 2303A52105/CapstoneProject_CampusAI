import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      // Integration tests use their own database; they are skipped if MongoDB is unreachable.
      MONGO_URI: process.env.MONGO_URI_TEST ?? 'mongodb://localhost:27017/campustwin_test',
      JWT_SECRET: 'test_secret_for_vitest_only',
      RATE_LIMIT_ENABLED: 'false',
      ENABLE_SCHEDULERS: 'false',
      ML_SERVICE_URL: 'http://127.0.0.1:59999', // nothing listens here: tests cover the "ML down" path
      SIMULATOR_CONTROL_URL: 'http://127.0.0.1:59998',
      CAMPUS_UTC_OFFSET_MINUTES: '330',
      LOG_LEVEL: 'error',
    },
  },
});
