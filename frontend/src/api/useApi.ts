import { DependencyList, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';
import { useLive } from '../realtime/LiveProvider';

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * Fetches `path` (null = skip). Re-fetches when deps change, every `pollMs`,
 * and whenever one of the listed real-time events arrives.
 */
export function useApi<T>(path: string | null, deps: DependencyList = [], opts: { pollMs?: number; refreshOn?: string[] } = {}): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const first = useRef(true);
  const { eventCounter } = useLive();
  const eventKey = (opts.refreshOn ?? []).map((e) => eventCounter[e] ?? 0).join(',');

  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    if (first.current) setLoading(true);
    api<T>(path, { signal: ctrl.signal })
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setError(e.message);
      })
      .finally(() => {
        first.current = false;
        setLoading(false);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, eventKey, ...deps]);

  useEffect(() => {
    if (!opts.pollMs || !path) return;
    const id = setInterval(() => setTick((t) => t + 1), opts.pollMs);
    return () => clearInterval(id);
  }, [opts.pollMs, path]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}
