import { z } from 'zod';
import { SensorReading } from '../models';
import { liveState } from './liveState';
import { realtime } from './realtime';

export const readingItemSchema = z.object({
  sensorId: z.string().min(1).max(100),
  value: z.number().finite(),
  timestamp: z.coerce.date().optional(),
  voltage: z.number().finite().optional(),
  current: z.number().finite().optional(),
  powerFactor: z.number().finite().min(0).max(1.2).optional(),
  occupancyCount: z.number().finite().min(0).optional(),
  setpointTemp: z.number().finite().optional(),
  isOn: z.boolean().optional(),
});

/** Accepts `{ readings: [...] }` or a single reading object (normalised to the former). */
export const ingestBodySchema = z.preprocess(
  (body) =>
    body && typeof body === 'object' && !Array.isArray(body) && !('readings' in body) ? { readings: [body] } : body,
  z.object({ readings: z.array(readingItemSchema).min(1, 'At least one reading is required').max(2000, 'Max 2000 readings per request') })
);

export type ReadingItem = z.infer<typeof readingItemSchema>;

export interface IngestResult {
  accepted: number;
  rejected: { sensorId: string; reason: string }[];
  buildingsUpdated: string[];
}

const MAX_FUTURE_MS = 5 * 60_000;
const MAX_AGE_MS = 30 * 86400_000;

export async function ingestReadings(items: ReadingItem[]): Promise<IngestResult> {
  const now = Date.now();
  const docs: Record<string, unknown>[] = [];
  const rejected: IngestResult['rejected'] = [];
  const touched = new Set<string>();
  const applied: { meta: NonNullable<ReturnType<typeof liveState.sensorByKey>>; value: number; ts: Date; isOn?: boolean }[] = [];

  for (const item of items) {
    const meta = liveState.sensorByKey(item.sensorId);
    if (!meta) {
      rejected.push({ sensorId: item.sensorId, reason: 'Unknown sensorId' });
      continue;
    }
    if (!meta.isActive) {
      rejected.push({ sensorId: item.sensorId, reason: 'Sensor is inactive' });
      continue;
    }
    const ts = item.timestamp ?? new Date(now);
    if (ts.getTime() > now + MAX_FUTURE_MS) {
      rejected.push({ sensorId: item.sensorId, reason: 'Timestamp is in the future' });
      continue;
    }
    if (ts.getTime() < now - MAX_AGE_MS) {
      rejected.push({ sensorId: item.sensorId, reason: 'Timestamp is too old (> 30 days)' });
      continue;
    }
    docs.push({
      sensor: meta.id,
      building: meta.buildingId,
      timestamp: ts,
      value: item.value,
      voltage: item.voltage,
      current: item.current,
      powerFactor: item.powerFactor,
      occupancyCount: item.occupancyCount,
      setpointTemp: item.setpointTemp,
      isOn: item.isOn,
    });
    applied.push({ meta, value: item.value, ts, isOn: item.isOn });
    touched.add(meta.buildingId);
  }

  if (docs.length) {
    await SensorReading.insertMany(docs, { ordered: false });
    for (const a of applied) liveState.apply(a.meta, a.value, a.ts, a.isOn);
    const buildings = [...touched].map((id) => liveState.snapshot(id)).filter(Boolean);
    realtime.emit('live:update', { ts: new Date().toISOString(), buildings, campus: liveState.campus() });
  }

  return { accepted: docs.length, rejected, buildingsUpdated: [...touched] };
}
