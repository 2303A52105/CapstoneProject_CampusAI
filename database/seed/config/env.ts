import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

const rootDir = path.resolve(__dirname, '../../..');
const envPath = path.join(rootDir, '.env');
const envExamplePath = path.join(rootDir, '.env.example');

if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else {
  console.warn(
    '[seed] No .env found at project root — falling back to .env.example values.\n' +
      '        Copy .env.example to .env and adjust MONGO_URI for your setup if needed.'
  );
  dotenv.config({ path: envExamplePath });
}

export const env = {
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/campustwin',
  electricityRateInrPerKwh: Number(process.env.ELECTRICITY_RATE_INR_PER_KWH ?? 8),
  waterRateInrPerKl: Number(process.env.WATER_RATE_INR_PER_KL ?? 25),
  gridCo2KgPerKwh: Number(process.env.GRID_CO2_KG_PER_KWH ?? 0.82),
};
