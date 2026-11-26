
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Droplets,
  Gauge,
  IndianRupee,
  Sun,
  TrendingUp,
  Zap
} from 'lucide-react';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';

import { useApi } from '../api/useApi';
import { useLive } from '../realtime/LiveProvider';

import type {
  Anomaly,
  BuildingAnalytics,
  DailyPoint,
  ForecastPayload,
  HourlyPoint,
  Overview,
  WaterPoint
} from '../api/types';

import {
  Card,
  Empty,
  ErrorBox,
  KpiCard,
  PageHeader,
  ScoreBar,
  ScoreRing,
  SeverityBadge,
  Spinner,
  StatusDot
} from '../components/ui';

import {
  AXIS,
  Chart,
  COLORS,
  GRID,
  TOOLTIP
} from '../components/charts';

import {
  ago,
  dayLabel,
  fmt,
  inr,
  timeLabel,
  typeLabel
} from '../lib/format';


export default function Dashboard() {

  const live = useLive();

  const overview = useApi<Overview>(
    '/dashboard/overview',
    [],
    {
      pollMs: 30000,
      refreshOn: [
        'anomaly:new',
        'anomaly:updated',
        'efficiency:updated',
        'prediction:updated'
      ]
    }
  );

  const hourly = useApi<{ points: HourlyPoint[] }>(
    '/energy/history?hours=24',
    [],
    { pollMs: 60000 }
  );

  const daily = useApi<{ points: DailyPoint[] }>(
    '/energy/history?granularity=day&hours=168',
    [],
    { pollMs: 120000 }
  );

  const water = useApi<{ points: WaterPoint[] }>(
    '/water/history?hours=24',
    [],
    { pollMs: 60000 }
  );

  const forecast = useApi<{ forecast: ForecastPayload }>(
    '/predictions/forecast?resource=electricity&horizon=24h',
    [],
    { refreshOn: ['prediction:updated'] }
  );

  const buildings = useApi<{ buildings: BuildingAnalytics[] }>(
    '/buildings/analytics?sort=consumption',
    [],
    { pollMs: 60000 }
  );

  const breakdown = useApi<{
    categories: { name: string; kwh: number }[]
  }>('/energy/breakdown?days=7');

  const anomalySummary = useApi<{
    timeline: {
      day: string;
      total: number;
      critical: number;
      high: number;
    }[]
  }>(
    '/anomalies/summary?days=7',
    [],
    { refreshOn: ['anomaly:new'] }
  );

  const recent = useApi<{ anomalies: Anomaly[] }>(
    '/anomalies?status=unresolved&limit=5',
    [],
    { refreshOn: ['anomaly:new', 'anomaly:updated'] }
  );


  // Dashboard loading and error handling

  if (overview.loading && !overview.data) {
    return <Spinner />;
  }

  if (overview.error && !overview.data) {
    return (
      <ErrorBox
        message={overview.error}
        onRetry={overview.reload}
      />
    );
  }

  if (!overview.data) {
    return (
      <ErrorBox
        message="Dashboard data is unavailable. Please refresh."
        onRetry={overview.reload}
      />
    );
  }


  const o = overview.data;
  const k = o.kpis;

  const powerKw =
    live.campus && !live.campus.isStale
      ? live.campus.powerKw
      : k.currentPowerKw;

  const solarKw =
    live.campus && !live.campus.isStale
      ? live.campus.solarKw
      : k.solarGenerationKw;


  // Actual versus predicted energy data

  const f = forecast.data?.forecast;

  const avp = f
    ? [
        ...f.history.slice(-24).map((h) => ({
          t: h.t,
          actual: h.value
        })),

        ...f.forecast.map((p) => ({
          t: p.t,
          predicted: p.value,
          band: [p.low, p.high] as [number, number]
        }))
      ]
    : [];


  return (
    <>

      <PageHeader
        title="Campus overview"
        subtitle={`Live view of energy, water and efficiency across ${o.buildings.length} buildings`}
        actions={
          <span className="text-xs text-slate-500">
            {live.campus?.updatedAt
              ? `Sensors updated ${ago(live.campus.updatedAt)}`
              : 'Waiting for sensor data...'}
          </span>
        }
      />


      {live.campus?.isStale && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          No live sensor data is arriving. Start the IoT simulator
          (npm run dev:simulator). Historical figures are still available.
        </div>
      )}


      {/* KPI CARDS */}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">

        <KpiCard
          label="Current power"
          value={fmt(powerKw, 1)}
          unit="kW"
          sub={`Grid ${fmt(Math.max(powerKw - solarKw, 0), 1)} kW`}
          icon={<Zap className="h-5 w-5" />}
          accent="#10b981"
        />

        <KpiCard
          label="Today's energy"
          value={fmt(k.todayEnergyKwh)}
          unit="kWh"
          sub={`Peak demand ${fmt(k.peakDemandTodayKw)} kW`}
          icon={<Activity className="h-5 w-5" />}
          accent="#3b82f6"
        />

        <KpiCard
          label="Today's cost"
          value={inr(k.todayCostInr)}
          sub={`@ ₹${o.tariff.electricityInrPerKwh}/kWh grid energy`}
          icon={<IndianRupee className="h-5 w-5" />}
          accent="#8b5cf6"
        />

        <KpiCard
          label="Water today"
          value={fmt(k.todayWaterLiters)}
          unit="L"
          sub={`Live flow ${fmt(live.campus?.waterLpm ?? o.live.waterLpm, 1)} L/min`}
          icon={<Droplets className="h-5 w-5" />}
          accent="#06b6d4"
        />

        <KpiCard
          label="Solar generation"
          value={fmt(solarKw, 1)}
          unit="kW"
          sub={`Covering ${fmt(live.campus?.solarCoveragePct ?? k.solarCoveragePct)}% of demand`}
          icon={<Sun className="h-5 w-5" />}
          accent="#f59e0b"
        />

        <KpiCard
          label="Active anomalies"
          value={k.activeAnomalies}
          sub={
            Object.entries(o.anomaliesBySeverity)
              .map(([s, n]) => `${n} ${s}`)
              .join(' · ') || 'All clear'
          }
          icon={<AlertTriangle className="h-5 w-5" />}
          accent={k.activeAnomalies ? '#ef4444' : '#10b981'}
        />

        <KpiCard
          label="Predicted next 24 h"
          value={
            k.predictedNext24hKwh == null
              ? '-'
              : fmt(k.predictedNext24hKwh)
          }
          unit={k.predictedNext24hKwh == null ? '' : 'kWh'}
          sub={
            k.predictedNext24hKwh == null
              ? 'Start the ML service to enable'
              : 'ML forecast (see Predictions)'
          }
          icon={<TrendingUp className="h-5 w-5" />}
          accent="#8b5cf6"
        />

        <div className="card flex items-center gap-4">
          <ScoreRing score={k.efficiencyScore} size={92} />

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="text-xs font-medium text-slate-500">
              Campus efficiency
            </div>

            <ScoreBar
              label="Energy"
              value={o.efficiency.components.energy}
            />

            <ScoreBar
              label="HVAC"
              value={o.efficiency.components.hvac}
            />
          </div>
        </div>

      </div>


      {/* ENERGY CONSUMPTION AND EFFICIENCY */}

      <div className="mt-4 grid gap-4 xl:grid-cols-3">

        <Card
          title="Energy consumption - last 24 h (kWh per hour)"
          className="xl:col-span-2"
        >
          {hourly.loading ? (
            <Spinner />
          ) : !hourly.data?.points.length ? (
            <Empty
              title="No energy data yet"
              hint="Run npm run seed or start the simulator."
            />
          ) : (
            <Chart>
              <AreaChart
                data={hourly.data.points.map((p) => ({
                  ...p,
                  t: timeLabel(p.hourStart)
                }))}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="t" {...AXIS} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />
                <Legend />

                <Area
                  type="monotone"
                  stackId="1"
                  dataKey="hvacKwh"
                  name="HVAC"
                  stroke={COLORS.hvac}
                  fill={COLORS.hvac}
                  fillOpacity={0.5}
                />

                <Area
                  type="monotone"
                  stackId="1"
                  dataKey="lightingKwh"
                  name="Lighting"
                  stroke={COLORS.lighting}
                  fill={COLORS.lighting}
                  fillOpacity={0.5}
                />

                <Area
                  type="monotone"
                  stackId="1"
                  dataKey="otherKwh"
                  name="Other equipment"
                  stroke={COLORS.other}
                  fill={COLORS.other}
                  fillOpacity={0.5}
                />

              </AreaChart>
            </Chart>
          )}
        </Card>


        <Card title="Efficiency breakdown">

          <div className="flex flex-col items-center gap-4">

            <ScoreRing score={o.efficiency.score} size={130} />

            <div className="w-full space-y-2.5">

              <ScoreBar
                label="Energy efficiency"
                value={o.efficiency.components.energy}
              />

              <ScoreBar
                label="Water efficiency"
                value={o.efficiency.components.water}
              />

              <ScoreBar
                label="HVAC efficiency"
                value={o.efficiency.components.hvac}
              />

              <ScoreBar
                label="Solar utilisation"
                value={o.efficiency.components.solar}
              />

              <ScoreBar
                label="Waste control"
                value={o.efficiency.components.waste}
              />

            </div>

            <div className="text-xs text-slate-500">
              Estimated waste {fmt(o.efficiency.wastePct, 1)}% of energy
              · anomaly penalty -{fmt(o.efficiency.anomalyPenalty, 1)}
            </div>

          </div>

        </Card>

      </div>


      {/* FORECAST AND BUILDING COMPARISON */}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">

        <Card
          title="Actual vs predicted (kWh per hour, campus)"
          right={
            f && (
              <span className="text-xs text-slate-500">
                Model: {typeLabel(f.model.name)}
              </span>
            )
          }
        >

          {forecast.loading ? (
            <Spinner />
          ) : forecast.error ? (
            <ErrorBox
              message={forecast.error}
              onRetry={forecast.reload}
            />
          ) : (
            <Chart>
              <ComposedChart
                data={avp.map((p) => ({
                  ...p,
                  label: timeLabel(p.t)
                }))}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="label" {...AXIS} interval={3} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />
                <Legend />

                <Area
                  type="monotone"
                  dataKey="band"
                  name="80% interval"
                  stroke="none"
                  fill={COLORS.predicted}
                  fillOpacity={0.15}
                />

                <Line
                  type="monotone"
                  dataKey="actual"
                  name="Actual"
                  stroke={COLORS.energy}
                  strokeWidth={2}
                  dot={false}
                />

                <Line
                  type="monotone"
                  dataKey="predicted"
                  name="Predicted"
                  stroke={COLORS.predicted}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                />

              </ComposedChart>
            </Chart>
          )}

        </Card>


        <Card title="Building comparison (average kWh per day, last 7 days)">

          {buildings.loading ? (
            <Spinner />
          ) : (
            <Chart>
              <BarChart
                data={buildings.data?.buildings.map((b) => ({
                  name: b.code,
                  kWh: b.kwhPerDay
                })) ?? []}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="name" {...AXIS} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />

                <Bar
                  dataKey="kWh"
                  fill={COLORS.energy}
                  radius={[4, 4, 0, 0]}
                />

              </BarChart>
            </Chart>
          )}

        </Card>


        {/* ENERGY CATEGORY BREAKDOWN */}

        <Card title="Energy by category (last 7 days)">

          {breakdown.loading ? (
            <Spinner />
          ) : (
            <Chart>
              <PieChart>

                <Pie
                  data={breakdown.data?.categories ?? []}
                  dataKey="kwh"
                  nameKey="name"
                  innerRadius={55}
                  outerRadius={85}
                  paddingAngle={2}
                  label={(e) =>
                    `${e.name} ${Math.round((e.percent ?? 0) * 100)}%`
                  }
                >

                  {breakdown.data?.categories.map((_, i) => (
                    <Cell
                      key={i}
                      fill={[
                        COLORS.hvac,
                        COLORS.lighting,
                        COLORS.other
                      ][i % 3]}
                    />
                  ))}

                </Pie>

                <Tooltip {...TOOLTIP} />

              </PieChart>
            </Chart>
          )}

        </Card>


        {/* WATER CONSUMPTION */}

        <Card title="Water consumption - last 24 h (litres per hour)">

          {water.loading ? (
            <Spinner />
          ) : !water.data?.points.length ? (
            <Empty title="No water data yet" />
          ) : (
            <Chart>
              <AreaChart
                data={water.data.points.map((p) => ({
                  ...p,
                  t: timeLabel(p.hourStart)
                }))}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="t" {...AXIS} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />

                <Area
                  type="monotone"
                  dataKey="totalLiters"
                  name="Litres"
                  stroke={COLORS.water}
                  fill={COLORS.water}
                  fillOpacity={0.35}
                />

              </AreaChart>
            </Chart>
          )}

        </Card>


        {/* SOLAR GENERATION */}

        <Card title="Solar generation - last 24 h (kWh per hour)">

          {hourly.loading ? (
            <Spinner />
          ) : (
            <Chart>
              <AreaChart
                data={hourly.data?.points.map((p) => ({
                  ...p,
                  t: timeLabel(p.hourStart)
                })) ?? []}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="t" {...AXIS} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />

                <Area
                  type="monotone"
                  dataKey="solarKwh"
                  name="Solar kWh"
                  stroke={COLORS.solar}
                  fill={COLORS.solar}
                  fillOpacity={0.4}
                />

              </AreaChart>
            </Chart>
          )}

        </Card>


        {/* DAILY PEAK DEMAND */}

        <Card title="Peak demand per day (kW, sum of building demand)">

          {daily.loading ? (
            <Spinner />
          ) : (
            <Chart>
              <BarChart
                data={daily.data?.points.map((p) => ({
                  ...p,
                  d: dayLabel(p.day)
                })) ?? []}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="d" {...AXIS} />
                <YAxis {...AXIS} />
                <Tooltip {...TOOLTIP} />

                <Bar
                  dataKey="peakDemandKw"
                  name="Peak kW"
                  fill="#ef4444"
                  radius={[4, 4, 0, 0]}
                />

              </BarChart>
            </Chart>
          )}

        </Card>


        {/* ANOMALY TIMELINE */}

        <Card title="Anomaly timeline (last 7 days)">

          {anomalySummary.loading ? (
            <Spinner />
          ) : !anomalySummary.data?.timeline.length ? (
            <Empty title="No anomalies in the last 7 days" />
          ) : (
            <Chart>
              <BarChart
                data={anomalySummary.data.timeline.map((t) => ({
                  ...t,
                  d: dayLabel(t.day)
                }))}
              >
                <CartesianGrid {...GRID} />
                <XAxis dataKey="d" {...AXIS} />
                <YAxis {...AXIS} allowDecimals={false} />
                <Tooltip {...TOOLTIP} />
                <Legend />

                <Bar
                  dataKey="total"
                  name="All"
                  fill="#f59e0b"
                  radius={[4, 4, 0, 0]}
                />

                <Bar
                  dataKey="critical"
                  name="Critical"
                  fill="#ef4444"
                  radius={[4, 4, 0, 0]}
                />

              </BarChart>
            </Chart>
          )}

        </Card>

      </div>


      {/* BUILDINGS AND RECENT ANOMALIES */}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">

        <Card
          title="Buildings"
          right={
            <Link
              className="text-xs text-brand-600 hover:underline"
              to="/digital-twin"
            >
              Open digital twin →
            </Link>
          }
        >

          <div className="divide-y divide-slate-100 dark:divide-slate-800">

            {o.buildings.map((b) => (

              <Link
                key={b.id}
                to={`/buildings/${b.id}`}
                className="flex items-center justify-between py-2 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40"
              >

                <div className="flex items-center gap-3">

                  <StatusDot
                    status={b.status}
                    label={false}
                  />

                  <span className="font-medium">
                    {b.name}
                  </span>

                </div>

                <div className="flex items-center gap-4 text-xs text-slate-500">

                  <span>
                    {fmt(live.buildings[b.id]?.powerKw ?? b.powerKw, 1)} kW
                  </span>

                  <span>
                    Eff. {fmt(b.efficiencyScore)}
                  </span>

                  {b.openAnomalies > 0 && (
                    <span className="font-semibold text-red-500">
                      {b.openAnomalies} ⚠
                    </span>
                  )}

                </div>

              </Link>

            ))}

          </div>

        </Card>


        <Card
          title="Latest open anomalies"
          right={
            <Link
              className="text-xs text-brand-600 hover:underline"
              to="/anomalies"
            >
              Anomaly center →
            </Link>
          }
        >

          {recent.loading ? (
            <Spinner />
          ) : !recent.data?.anomalies.length ? (
            <Empty
              title="No open anomalies"
              hint="Everything looks normal."
            />
          ) : (

            <div className="space-y-2">

              {recent.data.anomalies.map((a) => (

                <div
                  key={a._id}
                  className="rounded-lg border border-slate-200 p-2.5 text-sm dark:border-slate-800"
                >

                  <div className="flex items-center justify-between">

                    <span className="font-medium">
                      {a.building?.name}
                    </span>

                    <SeverityBadge severity={a.severity} />

                  </div>

                  <div className="mt-1 text-xs text-slate-500">
                    {a.probableCause}
                  </div>

                </div>

              ))}

            </div>

          )}

        </Card>

      </div>


      <p className="mt-6 flex items-center gap-1 text-xs text-slate-400">

        <Gauge className="h-3 w-3" />

        Efficiency score = weighted energy, HVAC, waste, water and solar
        components minus an open-anomaly penalty
        (see docs/ARCHITECTURE.md).

      </p>

    </>
  );
}
