import { ReactNode } from 'react';
import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';
import { SEVERITY_COLOR, STATUS_COLOR } from '../lib/format';

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-white">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, className = '', right }: { title?: string; children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <div className={`card ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between">
          {title && <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</h3>}
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

export function KpiCard({ label, value, unit, sub, icon, accent }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode; icon?: ReactNode; accent?: string }) {
  return (
    <div className="card flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
        <div className="mt-1 flex items-baseline gap-1">
          <span className="truncate text-2xl font-semibold text-slate-900 dark:text-white">{value}</span>
          {unit && <span className="text-xs text-slate-500">{unit}</span>}
        </div>
        {sub && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
      </div>
      {icon && <div className="rounded-lg p-2" style={{ background: `${accent ?? '#10b981'}1a`, color: accent ?? '#10b981' }}>{icon}</div>}
    </div>
  );
}

export function Spinner({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="flex-1">{message}</div>
      {onRetry && <button className="btn-secondary px-2 py-1 text-xs" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 text-center text-slate-500">
      <Inbox className="mb-2 h-8 w-8 opacity-60" />
      <div className="text-sm font-medium">{title}</div>
      {hint && <div className="mt-1 max-w-sm text-xs">{hint}</div>}
    </div>
  );
}

export function StatusDot({ status, label = true }: { status: string; label?: boolean }) {
  const c = STATUS_COLOR[status] ?? '#94a3b8';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium capitalize">
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: c, boxShadow: status === 'critical' ? `0 0 8px ${c}` : undefined }} />
      {label && status}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  const c = SEVERITY_COLOR[severity] ?? '#94a3b8';
  return (
    <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold capitalize" style={{ background: `${c}22`, color: c }}>
      {severity}
    </span>
  );
}

export function Badge({ children, color = '#64748b' }: { children: ReactNode; color?: string }) {
  return (
    <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `${color}22`, color }}>
      {children}
    </span>
  );
}

export function ScoreRing({ score, size = 120, label }: { score: number; size?: number; label?: string }) {
  const r = size / 2 - 9;
  const circ = 2 * Math.PI * r;
  const color = score >= 80 ? '#10b981' : score >= 60 ? '#f59e0b' : '#ef4444';
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.12} strokeWidth={9} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={9} strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - Math.min(Math.max(score, 0), 100) / 100)} style={{ transition: 'stroke-dashoffset .6s' }} />
      </svg>
      <div className="absolute text-center">
        <div className="text-2xl font-bold text-slate-900 dark:text-white">{Math.round(score)}</div>
        <div className="text-[10px] text-slate-500">{label ?? '/ 100'}</div>
      </div>
    </div>
  );
}

export function ScoreBar({ label, value }: { label: string; value: number | null }) {
  if (value == null) return null;
  const color = value >= 80 ? '#10b981' : value >= 60 ? '#f59e0b' : '#ef4444';
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs">
        <span className="text-slate-600 dark:text-slate-300">{label}</span>
        <span className="font-semibold" style={{ color }}>{Math.round(value)}</span>
      </div>
      <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800">
        <div className="h-1.5 rounded-full" style={{ width: `${Math.min(Math.max(value, 0), 100)}%`, background: color, transition: 'width .6s' }} />
      </div>
    </div>
  );
}
