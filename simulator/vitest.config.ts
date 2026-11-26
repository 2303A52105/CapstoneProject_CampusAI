import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    env: { CAMPUS_UTC_OFFSET_MINUTES: '330', SIMULATOR_INGEST_API_KEY: 'test_key', SIMULATOR_TARGET_API: 'http://127.0.0.1:59997/api/sensors/ingest' },
  },
});
