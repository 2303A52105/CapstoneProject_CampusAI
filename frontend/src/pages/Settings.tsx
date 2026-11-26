import { FormEvent, useState } from 'react';
import { api } from '../api/client';
import { useApi } from '../api/useApi';
import { useAuth } from '../auth/AuthContext';
import type { Role } from '../api/types';
import { Badge, Card, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { ago, dateTime, fmt } from '../lib/format';

interface Thresholds { highEnergyDeviationPct: number; lowOccupancyPct: number; waterLeakMultiplier: number; solarMinPct: number }
interface Health { status: string; database: string; mlService: string; simulator: string; liveData: { receiving: boolean; lastUpdate: string | null }; socketClients: number }
interface UserRow { id: string; name: string; email: string; role: Role; isActive: boolean; createdAt: string }

const FIELDS: { key: keyof Thresholds; label: string; hint: string; step: number }[] = [
  { key: 'highEnergyDeviationPct', label: 'High energy deviation (%)', hint: 'Flag electricity use this far above the normal level for the hour', step: 5 },
  { key: 'lowOccupancyPct', label: 'Low occupancy (% of peak)', hint: 'Below this the building counts as empty (HVAC / lighting waste rules)', step: 1 },
  { key: 'waterLeakMultiplier', label: 'Water leak multiplier (×)', hint: 'Flow above this multiple of normal is a suspected leak', step: 0.1 },
  { key: 'solarMinPct', label: 'Solar underperformance (% of normal)', hint: 'Daytime solar output below this share of normal is flagged', step: 5 },
];

export default function Settings() {
  const { user, can } = useAuth();
  const th = useApi<{ thresholds: Thresholds }>('/settings/thresholds');
  const sys = useApi<{ electricityRateInrPerKwh: number; waterRateInrPerKl: number; gridCo2KgPerKwh: number; campusUtcOffsetMinutes: number }>('/settings/system');
  const health = useApi<Health>('/health', [], { pollMs: 10000 });
  const users = useApi<{ users: UserRow[] }>(can('admin') ? '/users' : null);
  const ml = useApi<{ prediction: Record<string, { model_name: string; trained_at: string }>; anomaly: { trained_at: string; buildings: string[] } | null }>('/ml/status');
  const [form, setForm] = useState<Thresholds | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [nu, setNu] = useState({ name: '', email: '', password: '', role: 'viewer' as Role });
  const [bench, setBench] = useState<string | null>(null);
  const values = form ?? th.data?.thresholds ?? null;
  const staff = can('admin', 'facility_manager');

  async function saveThresholds(e: FormEvent) {
    e.preventDefault();
    if (!values) return;
    try {
      const r = await api<{ thresholds: Thresholds }>('/settings/thresholds', { method: 'PUT', body: values });
      setForm(r.thresholds);
      setMsg({ ok: true, text: 'Thresholds saved - new detections use them immediately.' });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  async function createUser(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/users', { method: 'POST', body: nu });
      setNu({ name: '', email: '', password: '', role: 'viewer' });
      users.reload();
      setMsg({ ok: true, text: 'User created.' });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  async function toggleUser(u: UserRow) {
    try {
      await api(`/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.isActive } });
      users.reload();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  async function retrain() {
    setMsg({ ok: true, text: 'Retraining models (this can take ~15 s)...' });
    try {
      await api('/predictions/train', { method: 'POST', body: {} });
      ml.reload();
      setMsg({ ok: true, text: 'Models retrained. Old forecasts were cleared; new ones are generated on demand.' });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }
  async function benchmark() {
    setBench('Running...');
    try {
      const r = await api<{ precision: number; recall: number; f1: number; note: string; true_positives: number; false_positives: number; false_negatives: number }>('/ml/anomaly-benchmark', { method: 'POST', body: {} });
      setBench(`Precision ${r.precision} · Recall ${r.recall} · F1 ${r.f1} (TP ${r.true_positives}, FP ${r.false_positives}, FN ${r.false_negatives}). ${r.note}`);
    } catch (err) {
      setBench((err as Error).message);
    }
  }
  const dot = (ok: boolean) => <Badge color={ok ? '#10b981' : '#ef4444'}>{ok ? 'up' : 'down'}</Badge>;

  return (
    <>
      <PageHeader title="Settings" subtitle="Alert thresholds, system health, ML models and user management" />
      {msg && <div className="mb-4">{msg.ok ? <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{msg.text}</div> : <ErrorBox message={msg.text} />}</div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Alert thresholds">
          {th.loading && !values ? <Spinner /> : values && (
            <form onSubmit={saveThresholds} className="space-y-3">
              {FIELDS.map((f) => (
                <div key={f.key}><label className="label" htmlFor={f.key}>{f.label}</label><input id={f.key} className="input" type="number" step={f.step} value={values[f.key]} disabled={!staff} onChange={(e) => setForm({ ...values, [f.key]: Number(e.target.value) })} /><div className="mt-0.5 text-[11px] text-slate-500">{f.hint}</div></div>
              ))}
              {staff ? <button className="btn-primary">Save thresholds</button> : <div className="text-xs text-slate-500">Read-only for viewers.</div>}
            </form>
          )}
        </Card>
        <div className="space-y-4">
          <Card title="System health">
            {health.data ? (
              <ul className="space-y-2 text-sm">
                <li className="flex justify-between">Database {dot(health.data.database === 'connected')}</li>
                <li className="flex justify-between">ML service {dot(health.data.mlService === 'up')}</li>
                <li className="flex justify-between">IoT simulator {dot(health.data.simulator === 'up')}</li>
                <li className="flex justify-between">Live sensor data {dot(health.data.liveData.receiving)}<span className="ml-auto pl-3 text-xs text-slate-500">{ago(health.data.liveData.lastUpdate)}</span></li>
                <li className="flex justify-between">Connected browser clients <b>{health.data.socketClients}</b></li>
              </ul>
            ) : <Spinner />}
          </Card>
          <Card title="Tariffs & constants (from .env)">
            {sys.data && <ul className="space-y-1 text-sm"><li>Electricity: <b>₹{sys.data.electricityRateInrPerKwh}/kWh</b></li><li>Water: <b>₹{sys.data.waterRateInrPerKl}/kL</b></li><li>Grid CO₂: <b>{sys.data.gridCo2KgPerKwh} kg/kWh</b></li><li>Campus UTC offset: <b>{fmt(sys.data.campusUtcOffsetMinutes / 60, 1)} h</b></li></ul>}
          </Card>
          <Card title="Machine-learning models">
            {ml.error ? <div className="text-sm text-slate-500">ML service unavailable: {ml.error}</div> : ml.data && (
              <ul className="space-y-1 text-sm">
                {Object.entries(ml.data.prediction).map(([k, v]) => <li key={k}>Forecast ({k}): <b>{v.model_name.replace(/_/g, ' ')}</b> · trained {dateTime(v.trained_at)}</li>)}
                {ml.data.anomaly && <li>Anomaly detector: Isolation Forest × {ml.data.anomaly.buildings.length} buildings · trained {dateTime(ml.data.anomaly.trained_at)}</li>}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {can('admin') && <button className="btn-secondary" onClick={retrain}>Retrain models</button>}
              {staff && <button className="btn-secondary" onClick={benchmark}>Run anomaly benchmark</button>}
            </div>
            {bench && <div className="mt-2 text-xs text-slate-500">{bench}</div>}
          </Card>
        </div>
      </div>
      {can('admin') && (
        <Card title="Users" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
            <table className="min-w-full text-sm"><thead><tr><th className="th">Name</th><th className="th">Email</th><th className="th">Role</th><th className="th">Status</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{users.data?.users.map((u) => (
                <tr key={u.id}><td className="td">{u.name}</td><td className="td text-xs">{u.email}</td><td className="td capitalize">{u.role.replace('_', ' ')}</td><td className="td">{dot(u.isActive)}</td>
                  <td className="td text-right">{u.id !== user?.id && <button className="btn-secondary px-2 py-1 text-xs" onClick={() => toggleUser(u)}>{u.isActive ? 'Disable' : 'Enable'}</button>}</td></tr>
              ))}</tbody></table>
            <form onSubmit={createUser} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <div className="text-sm font-semibold">Add user</div>
              <input className="input" placeholder="Name" required value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />
              <input className="input" type="email" placeholder="Email" required value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} />
              <input className="input" type="password" placeholder="Password (min 8 chars)" minLength={8} required value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
              <select className="input" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value as Role })}><option value="viewer">Viewer</option><option value="facility_manager">Facility manager</option><option value="admin">Admin</option></select>
              <button className="btn-primary w-full">Create user</button>
            </form>
          </div>
        </Card>
      )}
    </>
  );
}
