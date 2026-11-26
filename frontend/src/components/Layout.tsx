import { ReactNode, useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity, AlertTriangle, BarChart3, Bell, Building2, Box, FileText, FlaskConical, Gauge, Lightbulb, LogOut, Menu, Moon,
  Settings as SettingsIcon, Sun, TrendingUp, Droplets, X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useLive } from '../realtime/LiveProvider';
import { api } from '../api/client';
import type { AlertItem } from '../api/types';
import { ago } from '../lib/format';

const NAV = [
  { to: '/dashboard', label: 'Dashboard', icon: Gauge },
  { to: '/digital-twin', label: 'Digital Twin', icon: Box },
  { to: '/buildings', label: 'Buildings', icon: Building2 },
  { to: '/predictions', label: 'Predictions', icon: TrendingUp },
  { to: '/anomalies', label: 'Anomaly Center', icon: AlertTriangle },
  { to: '/recommendations', label: 'Recommendations', icon: Lightbulb },
  { to: '/simulator', label: 'What-If Simulator', icon: FlaskConical },
  { to: '/resources', label: 'Resources', icon: Droplets },
  { to: '/reports', label: 'Reports', icon: FileText },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

function useTheme() {
  const [dark, setDark] = useState(() => (localStorage.getItem('theme') ?? 'dark') === 'dark');
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  }, [dark]);
  return { dark, toggle: () => setDark((d) => !d) };
}

function AlertBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AlertItem[]>([]);
  const [unread, setUnread] = useState(0);
  const { eventCounter } = useLive();
  const nav = useNavigate();

  useEffect(() => {
    api<{ unread: number; alerts: AlertItem[] }>('/alerts?limit=15')
      .then((r) => {
        setItems(r.alerts);
        setUnread(r.unread);
      })
      .catch(() => undefined);
  }, [eventCounter['alert:new'], open]);

  const readAll = () => api('/alerts/read-all', { method: 'POST', body: {} }).then(() => { setUnread(0); setItems((i) => i.map((a) => ({ ...a, isRead: true }))); }).catch(() => undefined);

  return (
    <div className="relative">
      <button className="btn-secondary relative px-2.5" onClick={() => setOpen((o) => !o)} aria-label="Alerts">
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-96 max-w-[90vw] rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
            <span className="text-sm font-semibold">Alerts</span>
            <button className="text-xs text-brand-600 hover:underline" onClick={readAll}>Mark all read</button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 && <div className="p-6 text-center text-sm text-slate-500">No alerts yet</div>}
            {items.map((a) => (
              <button key={a._id} onClick={() => { setOpen(false); nav('/anomalies'); }} className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-xs last:border-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60 ${a.isRead ? 'opacity-60' : ''}`}>
                <div className="font-medium">{a.message}</div>
                <div className="mt-0.5 text-slate-500">{ago(a.createdAt)}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function LiveIndicator() {
  const { connected, campus, lastUpdate } = useLive();
  const receiving = connected && campus && !campus.isStale;
  const color = receiving ? '#10b981' : connected ? '#f59e0b' : '#ef4444';
  const text = receiving ? 'Live' : connected ? 'No sensor data' : 'Disconnected';
  return (
    <div className="hidden items-center gap-2 text-xs text-slate-500 sm:flex" title={lastUpdate ? `Last update ${ago(lastUpdate)}` : undefined}>
      <span className="relative flex h-2.5 w-2.5">
        {receiving && <span className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60" style={{ background: color }} />}
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: color }} />
      </span>
      {text}
    </div>
  );
}

function Toasts() {
  const { toasts, dismissToast } = useLive();
  const colors = { info: 'border-sky-400', warning: 'border-amber-400', critical: 'border-red-500' } as const;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-96 max-w-[92vw] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-lg border-l-4 bg-white p-3 text-sm shadow-lg dark:bg-slate-900 ${colors[t.level]}`}>
          <div className="flex-1">{t.message}</div>
          <button onClick={() => dismissToast(t.id)} aria-label="Dismiss"><X className="h-4 w-4 text-slate-400" /></button>
        </div>
      ))}
    </div>
  );
}

export default function Layout(): ReactNode {
  const { user, logout } = useAuth();
  const { dark, toggle } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-h-screen">
      <aside className={`fixed inset-y-0 left-0 z-40 w-60 transform border-r border-slate-200 bg-white transition-transform dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-14 items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-800">
          <Activity className="h-5 w-5 text-brand-500" />
          <div className="leading-tight">
            <div className="text-sm font-bold text-slate-900 dark:text-white">CampusTwin AI</div>
            <div className="text-[10px] text-slate-500">Smart campus operations</div>
          </div>
        </div>
        <nav className="space-y-0.5 p-2">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} onClick={() => setOpen(false)} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${isActive ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>
              <Icon className="h-4 w-4" /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="absolute inset-x-0 bottom-0 border-t border-slate-200 p-3 text-xs dark:border-slate-800">
          <div className="font-medium">{user?.name}</div>
          <div className="capitalize text-slate-500">{user?.role.replace('_', ' ')}</div>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
          <button className="btn-secondary px-2.5 lg:hidden" onClick={() => setOpen(true)} aria-label="Menu"><Menu className="h-4 w-4" /></button>
          <div className="flex items-center gap-2 text-sm text-slate-500"><BarChart3 className="hidden h-4 w-4 sm:block" /><span className="hidden sm:block">Energy &amp; resource optimisation</span></div>
          <div className="flex items-center gap-3">
            <LiveIndicator />
            <AlertBell />
            <button className="btn-secondary px-2.5" onClick={toggle} aria-label="Toggle theme">{dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}</button>
            <button className="btn-secondary" onClick={logout}><LogOut className="h-4 w-4" /><span className="hidden sm:inline">Sign out</span></button>
          </div>
        </header>
        <main className="flex-1 p-4 lg:p-6"><Outlet /></main>
      </div>
      <Toasts />
    </div>
  );
}
