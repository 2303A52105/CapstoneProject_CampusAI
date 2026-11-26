import { RawReadingRecord } from '../../database/seed/generators/generateReadings';
import { config } from './config';

export interface PostResult {
  ok: boolean;
  accepted: number;
  rejected: number;
  error?: string;
}

export function toPayload(records: RawReadingRecord[]) {
  return {
    readings: records.map((r) => ({
      sensorId: `${r.buildingCode}-${r.sensorSuffix}`,
      value: r.value,
      timestamp: r.timestamp.toISOString(),
      voltage: r.voltage,
      current: r.current,
      powerFactor: r.powerFactor,
      occupancyCount: r.occupancyCount,
      setpointTemp: r.setpointTemp,
      isOn: r.isOn,
    })),
  };
}

/** POSTs one batch to the backend ingestion API. Never throws. */
export async function postReadings(records: RawReadingRecord[]): Promise<PostResult> {
  try {
    const res = await fetch(config.targetApi, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
      body: JSON.stringify(toPayload(records)),
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json().catch(() => ({}))) as { accepted?: number; rejected?: unknown[]; error?: { message?: string } };
    if (!res.ok && res.status !== 207) {
      return { ok: false, accepted: 0, rejected: records.length, error: body.error?.message ?? `HTTP ${res.status}` };
    }
    return { ok: true, accepted: body.accepted ?? 0, rejected: body.rejected?.length ?? 0 };
  } catch (e) {
    return { ok: false, accepted: 0, rejected: records.length, error: (e as Error).message };
  }
}
