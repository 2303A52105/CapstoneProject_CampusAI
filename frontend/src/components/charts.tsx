import { ReactNode } from 'react';
import { ResponsiveContainer } from 'recharts';

/** Shared look for Recharts: works in light and dark mode. */
export const AXIS = { stroke: '#94a3b8', fontSize: 11, tickLine: false as const, axisLine: false as const };
export const GRID = { stroke: '#94a3b8', strokeOpacity: 0.2, strokeDasharray: '3 3' };
export const TOOLTIP = {
  contentStyle: { background: 'rgba(15,23,42,.95)', border: '1px solid #334155', borderRadius: 8, fontSize: 12, color: '#e2e8f0' },
  labelStyle: { color: '#94a3b8' },
  itemStyle: { color: '#e2e8f0' },
};
export const COLORS = { hvac: '#38bdf8', lighting: '#fbbf24', other: '#a78bfa', solar: '#f59e0b', grid: '#64748b', water: '#06b6d4', energy: '#10b981', predicted: '#8b5cf6' };

export function Chart({ height = 240, children }: { height?: number; children: ReactNode }) {
  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer>{children as React.ReactElement}</ResponsiveContainer>
    </div>
  );
}
