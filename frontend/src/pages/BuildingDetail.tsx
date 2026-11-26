import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';
import { useApi } from '../api/useApi';
import { useLive } from '../realtime/LiveProvider';
import type { Anomaly, BuildingAnalytics, HourlyPoint, Recommendation } from '../api/types';
import { Card, Empty, ErrorBox, KpiCard, PageHeader, ScoreBar, ScoreRing, SeverityBadge, Spinner, StatusDot } from '../components/ui';
import { AXIS, Chart, COLORS, GRID, TOOLTIP } from '../components/charts';
import { ago, fmt, inr, timeLabel, typeLabel } from '../lib/format';

interface Detail {
  building: { id: string; name: string; code: string; operatingHours: { start: string; end: string } };
  analytics: BuildingAnalytics;
  rooms: { _id: string; name: string; floor: number; type: string; maxCapacity: number; areaSqm: number }[];
  sensors: { id: string; sensorId: string; category: string; unit: string; isPrimary: boolean; isActive: boolean; room?: string }[];
  anomalies: Anomaly[];
  recommendations: Recommendation[];
  hourly: HourlyPoint[];
  weeklyKwh: number;
  weeklyCostInr: number;
}

export default function BuildingDetail() {
  const { id } = useParams();
  const live = useLive();
  const d = useApi<Detail>(`/buildings/${id}`, [id], { pollMs: 30000, refreshOn: ['anomaly:new', 'anomaly:updated', 'recommendation:updated'] });
  const readings = useApi<{ readings: { timestamp: string; value: number; sensorId: string }[] }>(`/buildings/${id}/readings?category=energy_meter&minutes=60&limit=2000`, [id], { pollMs: 10000 });
  const sensors = useApi<{ sensors: { id: string; sensorId: string; category: string; unit: string; latest: { value: number; timestamp: string } | null; isActive: boolean }[] }>(`/sensors?buildingId=${id}`, [id], { pollMs: 10000 });

  if (d.loading && !d.data) return <Spinner />;
  if (d.error && !d.data) return <ErrorBox message={d.error} onRetry={d.reload} />;
  const { building, analytics: a, rooms, anomalies, recommendations, hourly } = d.data!;
  const l = live.buildings[a.id] ?? a.live;
  // main meter only (primary energy sensor = the one without a room)
  const primary = d.data!.sensors.find((s) => s.category === 'energy_meter' && s.isPrimary)?.sensorId;
  const liveSeries = (readings.data?.readings ?? []).filter((r) => !primary || r.sensorId === primary).map((r) => ({ t: timeLabel(r.timestamp), kw: r.value }));

  return (
    <>
      <Link to="/buildings" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-600"><ArrowLeft className="h-4 w-4" /> All buildings</Link>
      <PageHeader title={building.name} subtitle={`${typeLabel(a.type)} · ${a.floors} floors · ${fmt(a.totalAreaSqm)} m² · open ${building.operatingHours.start}-${building.operatingHours.end}`} actions={<StatusDot status={a.status} />} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Current power" value={fmt(l?.powerKw ?? a.currentKw, 1)} unit="kW" sub={`HVAC ${fmt(l?.hvacKw ?? 0, 1)} kW · lighting ${fmt(l?.lightingKw ?? 0, 1)} kW`} />
        <KpiCard label="Today / 7-day energy" value={fmt(a.todayKwh)} unit="kWh" sub={`7 days: ${fmt(d.data!.weeklyKwh)} kWh · ${inr(d.data!.weeklyCostInr)}`} />
        <KpiCard label="Estimated waste" value={fmt(a.wasteKwhPerDay, 1)} unit="kWh/day" sub={`${inr(a.wasteCostPerDay)}/day · ${fmt(a.wastePct, 1)}% of energy`} accent="#f59e0b" />
        <div className="card flex items-center gap-4">
          <ScoreRing score={a.efficiencyScore} size={84} />
          <div className="flex-1 space-y-1.5"><ScoreBar label="Energy" value={a.efficiencyComponents.energy} /><ScoreBar label="HVAC" value={a.efficiencyComponents.hvac} /><ScoreBar label="Waste" value={a.efficiencyComponents.waste} /></div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Live power - last 60 minutes (kW)" right={<span className="text-xs text-slate-500">{l?.updatedAt ? `updated ${ago(l.updatedAt)}` : 'no live data'}</span>}>
          {readings.loading ? <Spinner /> : liveSeries.length < 2 ? <Empty title="No live readings in the last hour" hint="Start the IoT simulator to see live data here." /> : (
            <Chart height={220}><LineChart data={liveSeries}><CartesianGrid {...GRID} /><XAxis dataKey="t" {...AXIS} minTickGap={30} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} /><Line type="monotone" dataKey="kw" name="kW" stroke={COLORS.energy} dot={false} strokeWidth={2} isAnimationActive={false} /></LineChart></Chart>
          )}
        </Card>
        <Card title="Hourly energy - last 24 h (kWh)">
          {hourly.length === 0 ? <Empty title="No data" /> : (
            <Chart height={220}><AreaChart data={hourly.map((p) => ({ ...p, t: timeLabel(p.hourStart) }))}><CartesianGrid {...GRID} /><XAxis dataKey="t" {...AXIS} /><YAxis {...AXIS} /><Tooltip {...TOOLTIP} />
              <Area type="monotone" stackId="1" dataKey="hvacKwh" name="HVAC" stroke={COLORS.hvac} fill={COLORS.hvac} fillOpacity={0.5} />
              <Area type="monotone" stackId="1" dataKey="lightingKwh" name="Lighting" stroke={COLORS.lighting} fill={COLORS.lighting} fillOpacity={0.5} />
              <Area type="monotone" stackId="1" dataKey="otherKwh" name="Other" stroke={COLORS.other} fill={COLORS.other} fillOpacity={0.5} />
            </AreaChart></Chart>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={`Live sensor readings (${sensors.data?.sensors.length ?? 0} sensors)`}>
          <div className="max-h-80 overflow-y-auto">
            <table className="min-w-full text-sm"><thead><tr><th className="th">Sensor</th><th className="th">Type</th><th className="th text-right">Value</th><th className="th text-right">Updated</th></tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sensors.data?.sensors.map((s) => (
                  <tr key={s.id}><td className="td font-mono text-xs">{s.sensorId}</td><td className="td text-xs">{typeLabel(s.category)}</td>
                    <td className="td text-right font-medium">{s.latest ? `${fmt(s.latest.value, 1)} ${s.unit}` : '-'}</td><td className="td text-right text-xs text-slate-500">{s.latest ? ago(s.latest.timestamp) : '-'}</td></tr>
                ))}
              </tbody></table>
          </div>
        </Card>
        <div className="space-y-4">
          <Card title="Open anomalies">
            {anomalies.length === 0 ? <Empty title="No open anomalies" /> : anomalies.map((x) => (
              <div key={x._id} className="mb-2 rounded-lg border border-slate-200 p-2.5 text-sm last:mb-0 dark:border-slate-800">
                <div className="flex items-center justify-between"><span className="font-medium">{typeLabel(x.type)}</span><SeverityBadge severity={x.severity} /></div>
                <div className="mt-1 text-xs text-slate-500">{x.probableCause}</div>
                <div className="mt-1 text-xs">Observed <b>{fmt(x.observedValue, 1)}</b> · expected <b>{fmt(x.expectedValue, 1)}</b> · {x.deviationPct > 0 ? '+' : ''}{fmt(x.deviationPct)}%</div>
              </div>
            ))}
          </Card>
          <Card title="Recommendations">
            {recommendations.length === 0 ? <Empty title="No recommendations yet" hint="Generate them from the Recommendations page." /> : recommendations.map((r) => (
              <div key={r._id} className="mb-2 text-sm last:mb-0"><div className="font-medium">{r.title}</div><div className="text-xs text-slate-500">Save ~{inr(r.estimatedMonthlySavingInr)}/month · {fmt(r.estimatedEnergySavingKwhPerDay, 1)} kWh/day</div></div>
            ))}
          </Card>
        </div>
      </div>

      <Card title={`Rooms (${rooms.length})`} className="mt-4">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {rooms.map((r) => (<div key={r._id} className="rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-800"><div className="font-medium text-sm">{r.name}</div><div className="text-slate-500">Floor {r.floor} · {typeLabel(r.type)} · capacity {r.maxCapacity}</div></div>))}
        </div>
      </Card>
    </>
  );
}
