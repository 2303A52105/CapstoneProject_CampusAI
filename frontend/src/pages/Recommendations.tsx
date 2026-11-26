import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/AuthContext';
import type { Recommendation } from '../api/types';
import { Badge, Card, Empty, ErrorBox, KpiCard, PageHeader, Spinner } from '../components/ui';
import { fmt, inr } from '../lib/format';

const PRIORITY_COLOR = { high: '#ef4444', medium: '#f59e0b', low: '#38bdf8' } as const;

export default function Recommendations() {
  const { can } = useAuth();
  const [status, setStatus] = useState('active');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const list = useApi<{ totals: { monthlySavingInr: number; energySavingKwhPerDay: number; co2ReductionKgPerMonth: number }; recommendations: Recommendation[] }>(`/recommendations?status=${status}`, [status], { refreshOn: ['recommendation:updated', 'anomaly:new'] });

  async function generate() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ created: number; updated: number; removed: number }>('/recommendations/generate', { method: 'POST', body: {} });
      setMsg({ ok: true, text: `Optimisation engine finished: ${r.created} new, ${r.updated} refreshed, ${r.removed} outdated removed.` });
      list.reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function setItem(r: Recommendation, s: Recommendation['status']) {
    try {
      await api(`/recommendations/${r._id}`, { method: 'PATCH', body: { status: s } });
      list.reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  return (
    <>
      <PageHeader title="Recommendations" subtitle="Actionable, quantified ways to cut energy, water and cost"
        actions={<>
          <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter status"><option value="active">Active</option><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="implemented">Implemented</option><option value="dismissed">Dismissed</option></select>
          {can('admin', 'facility_manager') && <button className="btn-primary" onClick={generate} disabled={busy}><Sparkles className="h-4 w-4" /> {busy ? 'Analysing...' : 'Run optimisation engine'}</button>}
        </>} />
      {msg && <div className="mb-3">{msg.ok ? <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{msg.text}</div> : <ErrorBox message={msg.text} />}</div>}
      {list.loading && !list.data ? <Spinner /> : list.error && !list.data ? <ErrorBox message={list.error} onRetry={list.reload} /> : (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-3">
            <KpiCard label="Potential monthly saving" value={inr(list.data?.totals.monthlySavingInr)} sub="Upper bound: recommendations can overlap" accent="#10b981" />
            <KpiCard label="Energy saving potential" value={fmt(list.data?.totals.energySavingKwhPerDay, 1)} unit="kWh/day" accent="#3b82f6" />
            <KpiCard label="CO₂ reduction" value={fmt(list.data?.totals.co2ReductionKgPerMonth)} unit="kg/month" accent="#8b5cf6" />
          </div>
          {!list.data?.recommendations.length ? <Card><Empty title="No recommendations" hint="Click “Run optimisation engine” (needs the ML service) or wait for an anomaly to generate one." /></Card> : (
            <div className="grid gap-4 lg:grid-cols-2">
              {list.data.recommendations.map((r) => (
                <Card key={r._id}>
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <div><div className="font-semibold">{r.title}</div><div className="text-xs text-slate-500">{r.building?.name ?? 'Campus'}{r.sourceAnomaly ? ' · from a detected anomaly' : ''}</div></div>
                    <div className="flex flex-col items-end gap-1"><Badge color={PRIORITY_COLOR[r.priority]}>{r.priority} priority</Badge><Badge color={r.status === 'pending' ? '#64748b' : r.status === 'dismissed' ? '#94a3b8' : '#10b981'}>{r.status}</Badge></div>
                  </div>
                  <p className="mb-3 text-sm text-slate-600 dark:text-slate-300"><span className="font-medium">Reason: </span>{r.reason}</p>
                  <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                    <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-slate-500">Energy</div><div className="text-sm font-semibold">{fmt(r.estimatedEnergySavingKwhPerDay, 1)} kWh/day</div></div>
                    <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-slate-500">Cost</div><div className="text-sm font-semibold">{inr(r.estimatedCostSavingInrPerDay)}/day</div></div>
                    <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-slate-500">Monthly</div><div className="text-sm font-semibold text-emerald-600">{inr(r.estimatedMonthlySavingInr)}</div></div>
                    <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-slate-500">CO₂</div><div className="text-sm font-semibold">{fmt(r.estimatedCo2ReductionKgPerMonth)} kg/mo</div></div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>Difficulty: <b className="capitalize">{r.implementationDifficulty}</b> · Confidence: <b>{fmt(r.confidenceScore * 100)}%</b></span>
                    {can('admin', 'facility_manager') && (
                      <div className="flex gap-1.5">
                        {r.status !== 'accepted' && r.status !== 'implemented' && <button className="btn-secondary px-2 py-1" onClick={() => setItem(r, 'accepted')}>Accept</button>}
                        {r.status === 'accepted' && <button className="btn-primary px-2 py-1" onClick={() => setItem(r, 'implemented')}>Mark implemented</button>}
                        {r.status !== 'dismissed' && r.status !== 'implemented' && <button className="btn-secondary px-2 py-1" onClick={() => setItem(r, 'dismissed')}>Dismiss</button>}
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
