import { useState } from 'react';
import { api } from '../api/client';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/AuthContext';
import type { Anomaly, AnomalyStatus, BuildingAnalytics } from '../api/types';
import { Badge, Card, Empty, ErrorBox, PageHeader, SeverityBadge, Spinner } from '../components/ui';
import { dateTime, fmt, typeLabel } from '../lib/format';

const TYPES = ['high_energy_usage', 'hvac_waste', 'lighting_waste', 'water_leak_suspected', 'solar_underperformance', 'occupancy_mismatch'];
const STATUS_COLORS: Record<AnomalyStatus, string> = { open: '#ef4444', investigating: '#f59e0b', resolved: '#10b981', ignored: '#64748b' };

export default function Anomalies() {
  const { can } = useAuth();
  const [f, setF] = useState({ severity: '', buildingId: '', type: '', status: 'unresolved', from: '', to: '' });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const params = new URLSearchParams({ limit: '100' });
  (Object.entries(f) as [string, string][]).forEach(([k, v]) => v && params.set(k, k === 'from' || k === 'to' ? new Date(k === 'to' ? `${v}T23:59:59` : `${v}T00:00:00`).toISOString() : v));
  const list = useApi<{ total: number; anomalies: Anomaly[] }>(`/anomalies?${params}`, [params.toString()], { pollMs: 30000, refreshOn: ['anomaly:new', 'anomaly:updated'] });
  const buildings = useApi<{ buildings: BuildingAnalytics[] }>('/buildings');

  async function setStatus(a: Anomaly, status: AnomalyStatus) {
    setBusyId(a._id);
    setError(null);
    try {
      await api(`/anomalies/${a._id}`, { method: 'PATCH', body: { status } });
      list.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }
  const sel = (k: keyof typeof f) => ({ value: f[k], onChange: (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setF({ ...f, [k]: e.target.value }) });

  return (
    <>
      <PageHeader title="Anomaly center" subtitle="Abnormal consumption detected by rules, statistical baselines and Isolation Forest" />
      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div><label className="label">Severity</label><select className="input" {...sel('severity')}><option value="">All</option>{['critical', 'high', 'medium', 'low'].map((s) => <option key={s}>{s}</option>)}</select></div>
          <div><label className="label">Building</label><select className="input" {...sel('buildingId')}><option value="">All</option>{buildings.data?.buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
          <div><label className="label">Type</label><select className="input" {...sel('type')}><option value="">All</option>{TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select></div>
          <div><label className="label">Status</label><select className="input" {...sel('status')}><option value="unresolved">Unresolved</option><option value="">All</option>{['open', 'investigating', 'resolved', 'ignored'].map((s) => <option key={s}>{s}</option>)}</select></div>
          <div><label className="label">From</label><input type="date" className="input" {...sel('from')} /></div>
          <div><label className="label">To</label><input type="date" className="input" {...sel('to')} /></div>
        </div>
      </Card>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      {list.loading && !list.data ? <Spinner /> : list.error && !list.data ? <ErrorBox message={list.error} onRetry={list.reload} /> : !list.data?.anomalies.length ? (
        <Card><Empty title="No anomalies match these filters" hint="Great news if you expected none. Use the What-If page's fault injection to create one." /></Card>
      ) : (
        <div className="space-y-3">
          <div className="text-xs text-slate-500">{list.data.total} anomalies</div>
          {list.data.anomalies.map((a) => (
            <Card key={a._id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2"><SeverityBadge severity={a.severity} /><span className="font-semibold">{typeLabel(a.type)}</span><span className="text-sm text-slate-500">· {a.building?.name ?? 'Unknown building'}</span><Badge color={STATUS_COLORS[a.status]}>{a.status}</Badge></div>
                  <div className="mt-1 text-xs text-slate-500">{dateTime(a.detectedAt)} · {a.sensor?.sensorId ? `sensor ${a.sensor.sensorId} · ` : ''}detected by {a.detectionMethod.replace('_', ' ')}</div>
                </div>
                {can('admin', 'facility_manager') && (
                  <div className="flex flex-wrap gap-1.5">
                    {(['open', 'investigating', 'resolved', 'ignored'] as AnomalyStatus[]).filter((s) => s !== a.status).map((s) => (
                      <button key={s} className="btn-secondary px-2 py-1 text-xs capitalize" disabled={busyId === a._id} onClick={() => setStatus(a, s)}>{s === 'open' ? 'Re-open' : s === 'investigating' ? 'Investigate' : s === 'resolved' ? 'Resolve' : 'Ignore'}</button>
                    ))}
                  </div>
                )}
              </div>
              <div className="mt-3 grid gap-3 text-sm sm:grid-cols-4">
                <div><div className="text-xs text-slate-500">Observed</div><div className="font-semibold">{fmt(a.observedValue, 1)}</div></div>
                <div><div className="text-xs text-slate-500">Expected</div><div className="font-semibold">{fmt(a.expectedValue, 1)}</div></div>
                <div><div className="text-xs text-slate-500">Deviation</div><div className="font-semibold text-red-500">{a.deviationPct > 0 ? '+' : ''}{fmt(a.deviationPct)}%</div></div>
                <div className="sm:col-span-1"><div className="text-xs text-slate-500">Status</div><div className="font-semibold capitalize">{a.status}</div></div>
              </div>
              <div className="mt-3 space-y-1 text-sm"><div><span className="font-medium">Possible cause: </span><span className="text-slate-600 dark:text-slate-300">{a.probableCause}</span></div><div><span className="font-medium">Recommended action: </span><span className="text-slate-600 dark:text-slate-300">{a.recommendedAction}</span></div></div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
