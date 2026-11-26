import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from 'recharts';
import { FlaskConical, Play, Square, Zap } from 'lucide-react';
import { api } from '../api/client';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/AuthContext';
import type { BuildingAnalytics, SimulationResult } from '../api/types';
import { Badge, Card, ErrorBox, KpiCard, PageHeader, Spinner } from '../components/ui';
import { AXIS, Chart, GRID, TOOLTIP } from '../components/charts';
import { dateTime, fmt, inr } from '../lib/format';

interface Params { hvacReductionPct: number; lightingReductionPct: number; solarCapacityIncreasePct: number; operatingHoursShiftMin: number; hostelConsumptionReductionPct: number; waterConsumptionReductionPct: number; occupancyChangePct: number }
const DEFAULTS: Params = { hvacReductionPct: 0, lightingReductionPct: 0, solarCapacityIncreasePct: 0, operatingHoursShiftMin: 0, hostelConsumptionReductionPct: 0, waterConsumptionReductionPct: 0, occupancyChangePct: 0 };

const CONTROLS: { key: keyof Params; label: string; min: number; max: number; step: number; unit: string; hint?: string }[] = [
  { key: 'hvacReductionPct', label: 'Reduce HVAC usage', min: 0, max: 50, step: 1, unit: '%' },
  { key: 'lightingReductionPct', label: 'Reduce lighting usage', min: 0, max: 50, step: 1, unit: '%' },
  { key: 'solarCapacityIncreasePct', label: 'Increase solar capacity', min: 0, max: 300, step: 10, unit: '%', hint: 'Scales buildings that already have panels' },
  { key: 'operatingHoursShiftMin', label: 'Close earlier every weekday', min: 0, max: 180, step: 15, unit: 'min' },
  { key: 'hostelConsumptionReductionPct', label: 'Reduce hostel consumption', min: 0, max: 40, step: 1, unit: '%' },
  { key: 'waterConsumptionReductionPct', label: 'Reduce water consumption', min: 0, max: 50, step: 1, unit: '%' },
  { key: 'occupancyChangePct', label: 'Change occupancy', min: -30, max: 50, step: 5, unit: '%', hint: 'Positive = more people on campus' },
];

interface SimStatus {
  mode: 'live' | 'demo'; sent: number; failed: number; lastError: string | null;
  demo: { active: boolean; progressPct: number; virtualTime: string | null; events: { scenario: string; label: string; state: 'pending' | 'active' | 'finished' }[] };
  injected: { scenario: string; buildingCode: string; endsInSeconds: number }[];
}

function DemoPanel() {
  const { can } = useAuth();
  const status = useApi<SimStatus>('/simulator/status', [], { pollMs: 2000 });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(20);
  const call = async (path: string, body: unknown = {}) => {
    setErr(null);
    setMsg(null);
    try {
      await api(path, { method: 'POST', body });
      setMsg('Done.');
      status.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const s = status.data;
  const staff = can('admin', 'facility_manager');
  return (
    <Card title="Smart campus simulation (live demo)" right={s && <Badge color={s.demo.active ? '#10b981' : '#64748b'}>{s.demo.active ? 'Demo running' : 'Live mode'}</Badge>}>
      {status.error && !s ? <ErrorBox message={status.error} onRetry={status.reload} /> : (
        <>
          <p className="mb-3 text-xs text-slate-500">Replays a full campus day in ~3 minutes (occupancy, temperature, HVAC, lighting, solar and water follow the time of day) and injects three faults the system must detect on its own. Readings are stamped with the current time and stored like normal live data - re-run <code>npm run seed</code> afterwards for a clean dataset.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-primary" disabled={!staff || s?.demo.active} onClick={() => call('/simulator/demo/start')}><Play className="h-4 w-4" /> Start smart campus simulation</button>
            <button className="btn-secondary" disabled={!staff || !s?.demo.active} onClick={() => call('/simulator/demo/stop')}><Square className="h-4 w-4" /> Stop</button>
            {!staff && <span className="text-xs text-slate-500">Requires admin or facility manager</span>}
          </div>
          {s?.demo.active && (
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-xs"><span>Virtual time <b>{s.demo.virtualTime}</b></span><span>{s.demo.progressPct}%</span></div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800"><div className="h-2 rounded-full bg-brand-500 transition-all" style={{ width: `${s.demo.progressPct}%` }} /></div>
            </div>
          )}
          <ul className="mt-3 space-y-1.5 text-xs">
            {s?.demo.events.map((e) => (
              <li key={e.scenario} className="flex items-center gap-2"><Badge color={e.state === 'active' ? '#ef4444' : e.state === 'finished' ? '#10b981' : '#64748b'}>{e.state}</Badge>{e.label}</li>
            ))}
          </ul>
          <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
            <div className="mb-2 text-xs font-semibold">Inject a fault into the live stream (real time)</div>
            <div className="flex flex-wrap items-end gap-2">
              <div><label className="label">Duration (min)</label><input className="input !w-24" type="number" min={1} max={240} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></div>
              {[['hvac_after_hours', 'HVAC on, building empty'], ['water_leak', 'Hostel water leak'], ['high_energy', 'High energy (ECE)']].map(([id, label]) => (
                <button key={id} className="btn-secondary" disabled={!staff || s?.demo.active} onClick={() => call('/simulator/inject', { scenario: id, durationMinutes: minutes })}><Zap className="h-4 w-4" /> {label}</button>
              ))}
              <button className="btn-secondary" disabled={!staff} onClick={() => call('/simulator/clear')}>Clear faults</button>
            </div>
            {s?.injected.map((i) => <div key={i.scenario} className="mt-2 text-xs text-amber-600">Active: {i.scenario} on {i.buildingCode} ({Math.round(i.endsInSeconds / 60)} min left)</div>)}
          </div>
          {err && <div className="mt-3"><ErrorBox message={err} /></div>}
          {msg && <div className="mt-2 text-xs text-emerald-600">{msg} Watch the Dashboard, Digital Twin and Anomaly Center update in real time.</div>}
          {s && <div className="mt-3 text-[11px] text-slate-500">Simulator: {fmt(s.sent)} readings sent, {fmt(s.failed)} failed{s.lastError ? ` · last error: ${s.lastError}` : ''}</div>}
        </>
      )}
    </Card>
  );
}

export default function Simulator() {
  const { can } = useAuth();
  const [p, setP] = useState<Params>(DEFAULTS);
  const [target, setTarget] = useState('');
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buildings = useApi<{ buildings: BuildingAnalytics[] }>('/buildings');
  const history = useApi<{ simulations: { _id: string; label: string; createdAt: string; result: SimulationResult }[] }>('/simulations');

  async function run(save: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { ...p, save };
      if (target) body.targetBuildings = [target];
      const r = await api<{ result: SimulationResult }>('/simulations', { method: 'POST', body });
      setResult(r.result);
      if (save) history.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const changed = Object.values(p).some((v) => v !== 0);
  const r = result;

  return (
    <>
      <PageHeader title="What-if simulator" subtitle="Change operating parameters and see the effect on energy, cost, CO₂ and water before acting" />
      <div className="grid gap-4 xl:grid-cols-[400px_1fr]">
        <div className="space-y-4">
          <Card title="Scenario">
            <div className="mb-3"><label className="label">Apply to</label><select className="input" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Whole campus</option>{buildings.data?.buildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
            <div className="space-y-4">
              {CONTROLS.map((c) => (
                <div key={c.key}>
                  <div className="mb-1 flex justify-between text-xs"><label className="font-medium" htmlFor={c.key}>{c.label}</label><span className="font-semibold text-brand-600">{p[c.key] > 0 && c.key === 'occupancyChangePct' ? '+' : ''}{p[c.key]} {c.unit}</span></div>
                  <input id={c.key} type="range" className="w-full accent-emerald-500" min={c.min} max={c.max} step={c.step} value={p[c.key]} onChange={(e) => setP({ ...p, [c.key]: Number(e.target.value) })} />
                  {c.hint && <div className="text-[11px] text-slate-500">{c.hint}</div>}
                </div>
              ))}
            </div>
            <div className="mt-4 flex gap-2">
              <button className="btn-primary flex-1" disabled={busy || !changed} onClick={() => run(false)}><FlaskConical className="h-4 w-4" /> {busy ? 'Calculating...' : 'Run simulation'}</button>
              {can('admin', 'facility_manager') && <button className="btn-secondary" disabled={busy || !changed} onClick={() => run(true)}>Run &amp; save</button>}
              <button className="btn-secondary" onClick={() => { setP(DEFAULTS); setResult(null); }}>Reset</button>
            </div>
            {!can('admin', 'facility_manager') && <div className="mt-2 text-xs text-slate-500">Viewers can browse results but not run simulations.</div>}
            {error && <div className="mt-3"><ErrorBox message={error} /></div>}
          </Card>
          <DemoPanel />
        </div>

        <div className="space-y-4">
          {!r ? <Card><div className="py-16 text-center text-sm text-slate-500">Move a slider and press <b>Run simulation</b> to see before / after results.</div></Card> : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiCard label="Energy saved" value={fmt(r.energySavedKwhPerDay, 1)} unit="kWh/day" sub={`${fmt(r.energySavedPct, 1)}% of grid energy`} accent={r.energySavedKwhPerDay >= 0 ? '#10b981' : '#ef4444'} />
                <KpiCard label="Money saved / day" value={inr(r.costSavedInrPerDay)} sub={`${fmt(r.costSavedPct, 1)}% of cost`} accent="#3b82f6" />
                <KpiCard label="Monthly savings" value={inr(r.costSavedInrPerMonth)} sub="30-day month" accent="#8b5cf6" />
                <KpiCard label="CO₂ reduction" value={fmt(r.co2ReductionKgPerMonth)} unit="kg/month" accent="#14b8a6" />
              </div>
              <Card title="Before vs after (per day)">
                <div className="grid gap-4 md:grid-cols-2">
                  <Chart height={240}><BarChart data={[{ name: 'Energy (kWh)', Before: r.beforeEnergyKwhPerDay, After: r.afterEnergyKwhPerDay }]}><CartesianGrid {...GRID} /><XAxis dataKey="name" {...AXIS} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Legend /><Bar dataKey="Before" fill="#64748b" radius={[4, 4, 0, 0]} /><Bar dataKey="After" fill="#10b981" radius={[4, 4, 0, 0]} /></BarChart></Chart>
                  <Chart height={240}><BarChart data={[{ name: 'Cost (₹)', Before: r.beforeCostInrPerDay, After: r.afterCostInrPerDay }]}><CartesianGrid {...GRID} /><XAxis dataKey="name" {...AXIS} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Legend /><Bar dataKey="Before" fill="#64748b" radius={[4, 4, 0, 0]} /><Bar dataKey="After" fill="#3b82f6" radius={[4, 4, 0, 0]} /></BarChart></Chart>
                </div>
                <div className="mt-2 grid gap-3 text-sm sm:grid-cols-2">
                  <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-800/60"><div className="text-xs font-semibold text-slate-500">BEFORE</div>{fmt(r.beforeEnergyKwhPerDay)} kWh/day · {inr(r.beforeCostInrPerDay)}/day · {fmt(r.beforeWaterLitersPerDay)} L water/day</div>
                  <div className="rounded-lg bg-emerald-50 p-3 dark:bg-emerald-900/20"><div className="text-xs font-semibold text-emerald-600">AFTER</div>{fmt(r.afterEnergyKwhPerDay)} kWh/day · {inr(r.afterCostInrPerDay)}/day · {fmt(r.afterWaterLitersPerDay)} L water/day</div>
                </div>
                {r.waterSavedLitersPerDay !== 0 && <div className="mt-2 text-xs text-slate-500">Water saved: {fmt(r.waterSavedLitersPerDay)} L/day (≈ {inr(r.waterCostSavedInrPerMonth)}/month at the water tariff)</div>}
              </Card>
              <Card title="Impact by building (grid kWh per day)">
                <Chart height={260}><BarChart data={r.breakdown.map((b) => ({ name: b.code, Before: b.beforeKwh, After: b.afterKwh }))}><CartesianGrid {...GRID} /><XAxis dataKey="name" {...AXIS} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Legend /><Bar dataKey="Before" fill="#64748b" radius={[4, 4, 0, 0]} /><Bar dataKey="After" fill="#10b981" radius={[4, 4, 0, 0]} /></BarChart></Chart>
              </Card>
              <Card title="Model assumptions"><ul className="list-inside list-disc space-y-1 text-xs text-slate-500">{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></Card>
            </>
          )}
          <Card title="Saved simulations">
            {history.loading ? <Spinner /> : !history.data?.simulations.length ? <div className="py-4 text-center text-sm text-slate-500">No saved simulations yet.</div> : (
              <table className="min-w-full text-sm"><thead><tr><th className="th">Label</th><th className="th">Run</th><th className="th text-right">Saved kWh/day</th><th className="th text-right">₹/month</th></tr></thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{history.data.simulations.map((s) => <tr key={s._id}><td className="td">{s.label}</td><td className="td text-xs text-slate-500">{dateTime(s.createdAt)}</td><td className="td text-right">{fmt(s.result.energySavedKwhPerDay, 1)}</td><td className="td text-right font-medium">{inr(s.result.costSavedInrPerMonth)}</td></tr>)}</tbody></table>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
