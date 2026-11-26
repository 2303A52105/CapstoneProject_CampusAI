import { createContext, ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { tokenStore } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type { AlertItem, BuildingLive, CampusLive } from '../api/types';

export interface Toast { id: number; level: 'info' | 'warning' | 'critical'; message: string }

interface LiveState {
  connected: boolean;
  campus: CampusLive | null;
  buildings: Record<string, BuildingLive>;
  lastUpdate: string | null;
  eventCounter: Record<string, number>;
  toasts: Toast[];
  dismissToast: (id: number) => void;
  newAlerts: AlertItem[];
}

const Ctx = createContext<LiveState>({
  connected: false, campus: null, buildings: {}, lastUpdate: null, eventCounter: {}, toasts: [], dismissToast: () => {}, newAlerts: [],
});
export const useLive = () => useContext(Ctx);

const WATCHED = ['anomaly:new', 'anomaly:updated', 'alert:new', 'building:status', 'prediction:updated', 'recommendation:updated', 'efficiency:updated'];

/** Socket.IO connection: live sensor snapshots + push events (anomalies, alerts, ...). */
export function LiveProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [connected, setConnected] = useState(false);
  const [campus, setCampus] = useState<CampusLive | null>(null);
  const [buildings, setBuildings] = useState<Record<string, BuildingLive>>({});
  const [lastUpdate, setLastUpdate] = useState<string | null>(null);
  const [eventCounter, setEventCounter] = useState<Record<string, number>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [newAlerts, setNewAlerts] = useState<AlertItem[]>([]);
  const toastId = useRef(1);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    if (!user) return;
    const socket = io({ auth: { token: tokenStore.get() }, transports: ['websocket', 'polling'] });
    socketRef.current = socket;
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('live:update', (p: { ts: string; buildings: BuildingLive[]; campus: CampusLive }) => {
      setBuildings((prev) => {
        const next = { ...prev };
        for (const b of p.buildings) next[b.buildingId] = b;
        return next;
      });
      setCampus(p.campus);
      setLastUpdate(p.ts);
    });
    for (const ev of WATCHED) {
      socket.on(ev, (payload: unknown) => {
        setEventCounter((c) => ({ ...c, [ev]: (c[ev] ?? 0) + 1 }));
        if (ev === 'alert:new') {
          const a = payload as AlertItem;
          setNewAlerts((prev) => [a, ...prev].slice(0, 20));
          const id = toastId.current++;
          setToasts((t) => [...t.slice(-3), { id, level: a.level, message: a.message }]);
          setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 9000);
        }
      });
    }
    return () => {
      socket.close();
      socketRef.current = null;
      setConnected(false);
    };
  }, [user]);

  const value = useMemo<LiveState>(
    () => ({ connected, campus, buildings, lastUpdate, eventCounter, toasts, newAlerts, dismissToast: (id) => setToasts((t) => t.filter((x) => x.id !== id)) }),
    [connected, campus, buildings, lastUpdate, eventCounter, toasts, newAlerts]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
