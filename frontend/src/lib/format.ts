export const fmt = (n: number | null | undefined, digits = 0): string =>
  n == null || Number.isNaN(n) ? '-' : n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits });

export const inr = (n: number | null | undefined, digits = 0): string => (n == null ? '-' : `₹${fmt(n, digits)}`);

export const timeLabel = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const dayLabel = (iso: string): string => new Date(iso).toLocaleDateString([], { day: '2-digit', month: 'short' });
export const dateTime = (iso: string): string =>
  new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

export const typeLabel = (t: string): string => t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const STATUS_COLOR: Record<string, string> = { normal: '#10b981', warning: '#f59e0b', critical: '#ef4444' };
export const SEVERITY_COLOR: Record<string, string> = { low: '#38bdf8', medium: '#f59e0b', high: '#fb923c', critical: '#ef4444' };
