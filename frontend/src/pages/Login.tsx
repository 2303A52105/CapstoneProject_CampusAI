import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Activity, Loader2 } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

const DEMO = [
  { role: 'Admin', email: 'admin@campustwin.local', password: 'Admin@123' },
  { role: 'Facility Manager', email: 'facility@campustwin.local', password: 'Facility@123' },
  { role: 'Viewer', email: 'viewer@campustwin.local', password: 'Viewer@123' },
];

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      nav('/dashboard', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-slate-900 to-brand-900 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center text-white">
          <Activity className="mx-auto mb-2 h-10 w-10 text-brand-400" />
          <h1 className="text-2xl font-bold">CampusTwin AI</h1>
          <p className="text-sm text-slate-400">AI-powered digital twin for smart campus energy &amp; resource optimisation</p>
        </div>
        <form onSubmit={submit} className="card space-y-4 !p-6">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <div className="rounded-lg bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300" role="alert">{error}</div>}
          <button className="btn-primary w-full" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Sign in</button>
        </form>
        <div className="mt-4 rounded-xl border border-slate-700 bg-slate-900/60 p-3 text-xs text-slate-300">
          <div className="mb-2 font-semibold text-slate-200">Demo accounts (click to fill)</div>
          {DEMO.map((d) => (
            <button key={d.email} type="button" className="flex w-full justify-between rounded px-2 py-1 text-left hover:bg-slate-800" onClick={() => { setEmail(d.email); setPassword(d.password); }}>
              <span>{d.role}</span><span className="text-slate-400">{d.email}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
