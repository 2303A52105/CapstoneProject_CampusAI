import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useApi } from '../api/useApi';
import { useLive } from '../realtime/LiveProvider';
import type { BuildingAnalytics } from '../api/types';
import { Card, ErrorBox, PageHeader, Spinner, StatusDot } from '../components/ui';
import { fmt, inr, typeLabel } from '../lib/format';

const SORTS = [
  { id: 'consumption', label: 'Highest consumption' },
  { id: 'waste', label: 'Highest waste' },
  { id: 'efficiency', label: 'Lowest efficiency' },
  { id: 'cost', label: 'Highest cost' },
] as const;

const scoreColor = (s: number) => (s >= 80 ? 'text-emerald-500' : s >= 60 ? 'text-amber-500' : 'text-red-500');

export default function Buildings() {
  const [sort, setSort] = useState<(typeof SORTS)[number]['id']>('consumption');
  const { data, error, loading, reload } = useApi<{ buildings: BuildingAnalytics[] }>(`/buildings/analytics?sort=${sort}`, [sort], { pollMs: 30000, refreshOn: ['anomaly:new', 'efficiency:updated'] });
  const live = useLive();
  return (
    <>
      <PageHeader title="Building analytics" subtitle="Ranking of every building by consumption, waste, efficiency and cost (7-day basis)"
        actions={<select className="input !w-auto" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort buildings">{SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>} />
      {loading && !data ? <Spinner /> : error && !data ? <ErrorBox message={error} onRetry={reload} /> : (
        <Card className="overflow-x-auto !p-0">
          <table className="min-w-full text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800">
              <tr>{['#', 'Building', 'Status', 'Now (kW)', 'Avg (kW)', 'kWh / day', 'Predicted 24 h', 'Occupancy', 'Efficiency', 'Waste / day', 'Cost / day', 'Trend 24 h', 'Anomalies'].map((h) => <th key={h} className="th whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {data?.buildings.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="td text-slate-400">{b.rank}</td>
                  <td className="td"><Link to={`/buildings/${b.id}`} className="font-medium text-brand-600 hover:underline">{b.name}</Link><div className="text-xs text-slate-500">{typeLabel(b.type)}</div></td>
                  <td className="td"><StatusDot status={b.status} /></td>
                  <td className="td">{fmt(live.buildings[b.id]?.powerKw ?? b.currentKw, 1)}</td>
                  <td className="td">{fmt(b.avgKw, 1)}</td>
                  <td className="td font-medium">{fmt(b.kwhPerDay)}</td>
                  <td className="td">{b.predictedNext24hKwh == null ? '-' : fmt(b.predictedNext24hKwh)}</td>
                  <td className="td">{fmt(live.buildings[b.id]?.occupancy ?? b.occupancy, 0)}</td>
                  <td className={`td font-semibold ${scoreColor(b.efficiencyScore)}`}>{fmt(b.efficiencyScore, 1)}</td>
                  <td className="td">{fmt(b.wasteKwhPerDay, 1)} kWh <span className="text-xs text-slate-500">({fmt(b.wastePct, 1)}%)</span></td>
                  <td className="td">{inr(b.costPerDay)}</td>
                  <td className="td">{b.trendPct == null ? '-' : <span className={`inline-flex items-center ${b.trendPct > 10 ? 'text-red-500' : b.trendPct < -10 ? 'text-emerald-500' : 'text-slate-500'}`}>{b.trendPct >= 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}{fmt(Math.abs(b.trendPct), 1)}%</span>}</td>
                  <td className="td">{b.openAnomalies ? <span className="font-semibold text-red-500">{b.openAnomalies}</span> : <span className="text-slate-400">0</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <p className="mt-3 text-xs text-slate-500">Waste = HVAC + lighting energy used while occupancy was below 10% of the building's typical peak (85% counted as avoidable). Efficiency combines energy, HVAC, waste, water and solar components minus an open-anomaly penalty.</p>
    </>
  );
}
