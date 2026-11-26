import { useState } from 'react';
import { RefreshCw, Info } from 'lucide-react';
import { Area, CartesianGrid, ComposedChart, Legend, Line, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api/client';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/AuthContext';
import type { BuildingAnalytics, ForecastPayload } from '../api/types';
import { Card, Empty, ErrorBox, KpiCard, PageHeader, Spinner } from '../components/ui';
import { AXIS, Chart, COLORS, GRID, TOOLTIP } from '../components/charts';
import { dateTime, fmt, typeLabel } from '../lib/format';

interface ModelStatus {
  prediction: Record<string, {
    model_name: string; trained_at: string; n_rows: number; data_note: string; beats_naive_baseline?: boolean; baseline_note?: string;
    metrics: { mae: number; rmse: number; r2: number; wmape: number; baseline_mae_same_hour_yesterday?: number; baseline_cv_rmse?: number; cv_mean_rmse?: number };
    comparison: Record<string, { cv_mean_rmse: number; holdout_rmse: number; holdout_r2: number }>;
  }>;
}

export default function Predictions() {
  const { can } = useAuth();
  const [buildingId, setBuildingId] = useState('');
  const [resource, setResource] = useState<'electricity' | 'water'>('electricity');
  const [horizon, setHorizon] = useState<'1h' | '6h' | '24h' | '7d'>('24h');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const buildings = useApi<{ buildings: BuildingAnalytics[] }>('/buildings');
  const q = `resource=${resource}&horizon=${horizon}${buildingId ? `&buildingId=${buildingId}` : ''}`;
  const fc = useApi<{ forecast: ForecastPayload }>(`/predictions/forecast?${q}`, [q], { refreshOn: ['prediction:updated'] });
  const acc = useApi<{ samples: number; mae: number | null; rmse: number | null; wmapePct: number | null; series: { t: string; predicted: number; actual: number }[] }>(`/predictions/accuracy?${q}`, [q]);
  const model = useApi<ModelStatus>('/predictions/model');

  async function regenerate() {
    setBusy(true);
    setActionError(null);
    try {
      await api('/predictions/generate', { method: 'POST', body: { resource, horizon, buildingId: buildingId || undefined } });
      fc.reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const f = fc.data?.forecast;
  const m = model.data?.prediction?.[resource];
  const chart = f ? [
    ...f.history.slice(-(horizon === '7d' ? 72 : 36)).map((h) => ({ t: h.t, actual: h.value })),
    ...f.forecast.map((p) => ({ t: p.t, predicted: p.value, band: [p.low, p.high] as [number, number] })),
  ] : [];
  const unit = resource === 'electricity' ? 'kWh' : 'L';
  const horizonLabel = { '1h': 'next hour', '6h': 'next 6 hours', '24h': 'next 24 hours', '7d': 'next 7 days' }[horizon];

  return (
    <>
      <PageHeader title="Prediction center" subtitle="ML forecasts of hourly consumption with an 80% confidence interval"
        actions={can('admin', 'facility_manager') && <button className="btn-primary" onClick={regenerate} disabled={busy}><RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> Generate new forecast</button>} />
      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div><label className="label">Scope</label><select className="input" value={buildingId} onChange={(e) => setBuildingId(e.target.value)}><option value="">Whole campus</option>{buildings.data?.buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
          <div><label className="label">Resource</label><select className="input" value={resource} onChange={(e) => setResource(e.target.value as typeof resource)}><option value="electricity">Electricity (kWh)</option><option value="water">Water (litres)</option></select></div>
          <div><label className="label">Prediction horizon</label><select className="input" value={horizon} onChange={(e) => setHorizon(e.target.value as typeof horizon)}><option value="1h">Next hour</option><option value="6h">Next 6 hours</option><option value="24h">Next 24 hours</option><option value="7d">Next 7 days</option></select></div>
        </div>
        {actionError && <div className="mt-3"><ErrorBox message={actionError} /></div>}
      </Card>

      {fc.loading && !f ? <Spinner label="Forecasting..." /> : fc.error && !f ? <ErrorBox message={fc.error} onRetry={fc.reload} /> : f && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiCard label={`Predicted ${resource} - ${horizonLabel}`} value={fmt(f.totalPredicted)} unit={unit} sub={`Generated ${dateTime(f.generatedAt)}`} accent="#8b5cf6" />
            <KpiCard label="Model used" value={typeLabel(f.model.name)} sub={`Trained on simulated data${m ? ` · ${fmt(m.n_rows)} rows` : ''}`} accent="#3b82f6" />
            <KpiCard label="Hold-out accuracy (last 24 h)" value={f.model.metrics.mae == null ? '-' : fmt(f.model.metrics.mae as number, 2)} unit={`MAE (${unit})`} sub={`RMSE ${fmt(f.model.metrics.rmse as number, 2)} · R² ${fmt(f.model.metrics.r2 as number, 3)}`} accent="#10b981" />
          </div>
          <Card title={`History and forecast (${unit} per hour)`} className="mt-4">
            {chart.length === 0 ? <Empty title="No data to chart" /> : (
              <Chart height={320}><ComposedChart data={chart.map((p) => ({ ...p, label: dateTime(p.t) }))}>
                <CartesianGrid {...GRID} /><XAxis dataKey="label" {...AXIS} minTickGap={50} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Legend />
                <Area type="monotone" dataKey="band" name="80% confidence interval" stroke="none" fill={COLORS.predicted} fillOpacity={0.18} />
                <Line type="monotone" dataKey="actual" name="Historical (actual)" stroke={COLORS.energy} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="predicted" name="Prediction" stroke={COLORS.predicted} strokeWidth={2} strokeDasharray="5 4" dot={false} />
              </ComposedChart></Chart>
            )}
            {f.model && <p className="mt-2 text-xs text-slate-500">Confidence interval = ±1.28 × the model's hold-out error for that building, widened with horizon (normal-residual assumption).</p>}
          </Card>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card title="Predicted total by building">
              <table className="min-w-full text-sm"><thead><tr><th className="th">Building</th><th className="th text-right">{horizonLabel} ({unit})</th></tr></thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{[...f.byBuilding].sort((a, b) => b.total - a.total).map((b) => <tr key={b.buildingId}><td className="td">{b.name}</td><td className="td text-right font-medium">{fmt(b.total)}</td></tr>)}</tbody></table>
            </Card>
            <Card title="Past predictions vs what actually happened">
              {acc.loading ? <Spinner /> : !acc.data?.series.length ? <Empty title="Not enough elapsed predictions yet" hint="Forecasts are compared with actuals once their target hour has passed (a few hours after generating one)." /> : (
                <>
                  <div className="mb-2 text-xs text-slate-500">{acc.data.samples} predictions compared · MAE {fmt(acc.data.mae, 2)} · RMSE {fmt(acc.data.rmse, 2)} · weighted MAPE {fmt(acc.data.wmapePct, 1)}%</div>
                  <Chart height={200}><ComposedChart data={acc.data.series.map((p) => ({ ...p, label: dateTime(p.t) }))}><CartesianGrid {...GRID} /><XAxis dataKey="label" {...AXIS} minTickGap={50} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Legend />
                    <Line dataKey="actual" name="Actual" stroke={COLORS.energy} dot={false} strokeWidth={2} /><Line dataKey="predicted" name="Predicted" stroke={COLORS.predicted} dot={false} strokeDasharray="5 4" strokeWidth={2} /></ComposedChart></Chart>
                </>
              )}
            </Card>
          </div>
        </>
      )}

      {m && (
        <Card title={`Model evaluation - ${resource}`} className="mt-4">
          <div className="mb-3 flex items-start gap-2 rounded-lg bg-slate-100 p-3 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300"><Info className="mt-0.5 h-4 w-4 shrink-0" /><div><b>Honest note:</b> {m.data_note}<br />{m.baseline_note}</div></div>
          <div className="overflow-x-auto"><table className="min-w-full text-sm"><thead><tr><th className="th">Model</th><th className="th text-right">CV RMSE</th><th className="th text-right">Hold-out RMSE</th><th className="th text-right">Hold-out R²</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {Object.entries(m.comparison).map(([name, c]) => (
                <tr key={name} className={name === m.model_name ? 'bg-brand-50 font-semibold dark:bg-brand-900/20' : ''}><td className="td">{typeLabel(name)}{name === m.model_name && ' ✓ selected'}</td><td className="td text-right">{fmt(c.cv_mean_rmse, 2)}</td><td className="td text-right">{fmt(c.holdout_rmse, 2)}</td><td className="td text-right">{fmt(c.holdout_r2, 3)}</td></tr>
              ))}
              {m.metrics.baseline_cv_rmse != null && <tr className="text-slate-500"><td className="td">Naive baseline: same hour yesterday</td><td className="td text-right">{fmt(m.metrics.baseline_cv_rmse, 2)}</td><td className="td text-right" colSpan={2}>MAE {fmt(m.metrics.baseline_mae_same_hour_yesterday, 2)}</td></tr>}
            </tbody></table></div>
          <p className="mt-2 text-xs text-slate-500">Validation: expanding-window time-series cross-validation (3 folds × 24 h); hold-out = last 24 h. Trained {dateTime(m.trained_at)}.</p>
        </Card>
      )}
    </>
  );
}
