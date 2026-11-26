import mongoose from 'mongoose';
import { env } from './env';

export async function connectDb(): Promise<void> {
  mongoose.set('strictQuery', true);
  await mongoose.connect(env.mongoUri);
  console.log(`[seed] Connected to MongoDB at ${env.mongoUri}`);
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
  console.log('[seed] Disconnected from MongoDB.');
}
