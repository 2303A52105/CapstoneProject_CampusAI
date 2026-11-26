import { env } from '../config/env';
import { ApiError } from '../lib/errors';
import { logger } from '../lib/logger';

export interface MlRequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  timeoutMs?: number;
}

/** Thin HTTP client for the Python ML service (FastAPI). */
export async function mlRequest<T>(path: string, opts: MlRequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? env.mlTimeoutMs);
  let res: Response;
  try {
    res = await fetch(`${env.mlServiceUrl}${path}`, {
      method: opts.method ?? (opts.body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    logger.debug(`ML service unreachable at ${env.mlServiceUrl}${path}`, e);
    throw ApiError.unavailable(
      `ML service is not reachable at ${env.mlServiceUrl}. Start it (see README) or check ML_SERVICE_URL.`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const detail = (data as { detail?: unknown })?.detail;
    const message = typeof detail === 'string' ? detail : `ML service returned HTTP ${res.status}`;
    throw new ApiError(res.status >= 500 ? 502 : res.status, 'ML_ERROR', message, detail);
  }
  return data as T;
}

export async function mlHealth(): Promise<{ ok: boolean; detail?: unknown }> {
  try {
    const data = await mlRequest<Record<string, unknown>>('/health', { timeoutMs: 3000 });
    return { ok: true, detail: data };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}
