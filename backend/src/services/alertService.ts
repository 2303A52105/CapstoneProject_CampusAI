import { Types } from 'mongoose';
import { Alert } from '../models';
import { AlertLevel } from '../models/Alert';
import { realtime } from './realtime';

export async function createAlert(input: {
  building?: Types.ObjectId | string;
  level: AlertLevel;
  message: string;
  sourceType: 'anomaly' | 'threshold' | 'system';
  sourceId?: Types.ObjectId | string;
}) {
  const doc = await Alert.create({
    building: input.building,
    level: input.level,
    message: input.message,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
  });
  const populated = await Alert.findById(doc._id).populate('building', 'name code').lean();
  realtime.emit('alert:new', populated);
  return doc;
}

/** Creates an info alert at most once per `windowMs` for the same message prefix. */
export async function createThrottledAlert(
  key: string,
  windowMs: number,
  input: Parameters<typeof createAlert>[0]
) {
  const since = new Date(Date.now() - windowMs);
  const recent = await Alert.findOne({ message: new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), createdAt: { $gte: since } }).lean();
  if (recent) return null;
  return createAlert(input);
}
