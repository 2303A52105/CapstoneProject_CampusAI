
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Tooltip,
  XAxis,
  YAxis,
  Area,
  AreaChart
} from 'recharts';

import {
  Droplets,
  Flame,
  Lightbulb,
  Sun,
  Zap
} from 'lucide-react';

import { useApi } from '../api/useApi';
import type { DailyPoint } from '../api/types';

import {
  Card,
  Empty,
  ErrorBox,
  KpiCard,
  PageHeader,
  Spinner
} from '../components/ui';

import {
  AXIS,
  Chart,
  COLORS,
  GRID,
  TOOLTIP
} from '../components/charts';

import {
  dayLabel,
  fmt,
  inr,
  timeLabel
} from '../lib/format';


interface Summary {
  days: number;

  electricity: {
    kwh: number;
    gridKwh: number;
    peakDemandKw: number;
    costInr: number;
    liveKw: number;
  };

  water: {
    liters: number;
    costInr: number;
    peakFlowLpm: number;
    liveFlowLpm: number;
  };

  solar: {
    kwh: number;
    liveKw: number;
    contributionPct: number;
    liveCoveragePct: number;
  };

  hvac: {
    kwh: number;
    liveKw: number;
    runtimeBuildingHours: number;
  };

  lighting: {
    kwh: number;
    liveKw: number;
    runtimeBuildingHours: number;
  };

  daily: DailyPoint[];
}


interface Leaks {
  perBuilding: {
    buildingId: string;
    name: string;
    litersPerDay: number;
    nightLitersPerDay: number;
    nightSharePct: number;
  }[];

  openLeakAnomalies: {
    _id: string;
    building: { name: string } | null;
    probableCause: string;
    severity: string;
  }[];
}


interface WaterHistory {
  points: {
    hourStart: string;
    totalLiters: number;
    tankLevelPct: number | null;
  }[];
}


export default function Resources() {

  // Fetch resource summary
  const s = useApi<Summary>(
    '/resources/summary?days=7',
    [],
    { pollMs: 30000 }
  );

  // Fetch water leakage information
  const leaks = useApi<Leaks>(
    '/water/leaks',
    [],
    {
      pollMs: 60000,
      refreshOn: ['anomaly:new']
    }
  );

  // Fetch water history
  const wh = useApi<WaterHistory>(
    '/water/history?hours=48'
  );


  // Loading state
  if (s.loading && !s.data) {
    return <Spinner />;
  }


  // API error state
  if (s.error && !s.data) {
    return (
      <ErrorBox
        message={s.error}
        onRetry={s.reload}
      />
    );
  }


  // Prevent null data crashes
  if (!s.data) {
    return (
      <ErrorBox
        message="Resource summary data is unavailable. Please try again."
        onRetry={s.reload}
      />
    );
  }


  // Safely access API response
  const d = s.data;


  // Safe fallback values for missing response fields
  const electricity = d.electricity ?? {
    kwh: 0,
    gridKwh: 0,
    peakDemandKw: 0,
    costInr: 0,
    liveKw: 0
  };

  const water = d.water ?? {
    liters: 0,
    costInr: 0,
    peakFlowLpm: 0,
    liveFlowLpm: 0
  };

  const solar = d.solar ?? {
    kwh: 0,
    liveKw: 0,
    contributionPct: 0,
    liveCoveragePct: 0
  };

  const hvac = d.hvac ?? {
    kwh: 0,
    liveKw: 0,
    runtimeBuildingHours: 0
  };

  const lighting = d.lighting ?? {
    kwh: 0,
    liveKw: 0,
    runtimeBuildingHours: 0
  };


  // Safe chart data
  const daily = Array.isArray(d.daily)
    ? d.daily
    : [];

  const waterPoints = Array.isArray(wh.data?.points)
    ? wh.data.points
    : [];

  const buildingLeaks = Array.isArray(leaks.data?.perBuilding)
    ? leaks.data.perBuilding
    : [];

  const openLeakAnomalies = Array.isArray(
    leaks.data?.openLeakAnomalies
  )
    ? leaks.data.openLeakAnomalies
    : [];


  return (
    <>
      <PageHeader
        title="Resource management"
        subtitle={`Electricity, water, solar, HVAC and lighting - last ${d.days ?? 7} days`}
      />


      {/* Resource KPI Cards */}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">

        <KpiCard
          label="Electricity"
          value={fmt(electricity.kwh ?? 0)}
          unit="kWh"
          sub={`${inr(electricity.costInr ?? 0)} · peak ${fmt(electricity.peakDemandKw ?? 0)} kW`}
          icon={<Zap className="h-5 w-5" />}
          accent="#10b981"
        />

        <KpiCard
          label="Water"
          value={fmt(water.liters ?? 0)}
          unit="L"
          sub={`${inr(water.costInr ?? 0)} · peak ${fmt(water.peakFlowLpm ?? 0, 1)} L/min`}
          icon={<Droplets className="h-5 w-5" />}
          accent="#06b6d4"
        />

        <KpiCard
          label="Solar"
          value={fmt(solar.kwh ?? 0)}
          unit="kWh"
          sub={`${fmt(solar.contributionPct ?? 0, 1)}% of demand · now ${fmt(solar.liveKw ?? 0, 1)} kW`}
          icon={<Sun className="h-5 w-5" />}
          accent="#f59e0b"
        />

        <KpiCard
          label="HVAC"
          value={fmt(hvac.kwh ?? 0)}
          unit="kWh"
          sub={`${fmt(hvac.runtimeBuildingHours ?? 0)} building-hours running`}
          icon={<Flame className="h-5 w-5" />}
          accent="#38bdf8"
        />

        <KpiCard
          label="Lighting"
          value={fmt(lighting.kwh ?? 0)}
          unit="kWh"
          sub={`${fmt(lighting.runtimeBuildingHours ?? 0)} building-hours on`}
          icon={<Lightbulb className="h-5 w-5" />}
          accent="#fbbf24"
        />

      </div>


      {/* Resource Charts */}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">


        {/* Daily Electricity */}

        <Card title="Daily electricity by category (kWh)">

          {daily.length === 0 ? (
            <Empty title="No electricity data available" />
          ) : (
            <Chart>
              <BarChart
                data={daily.map((x) => ({
                  ...x,
                  d: dayLabel(x.day),
                  other: Math.max(
                    (x.totalKwh ?? 0) -
                    (x.hvacKwh ?? 0) -
                    (x.lightingKwh ?? 0),
                    0
                  )
                }))}
              >
                <CartesianGrid {...GRID} />

                <XAxis
                  dataKey="d"
                  {...AXIS}
                />

                <YAxis {...AXIS} />

                <Tooltip {...TOOLTIP} />

                <Legend />

                <Bar
                  dataKey="hvacKwh"
                  name="HVAC"
                  stackId="a"
                  fill={COLORS.hvac}
                />

                <Bar
                  dataKey="lightingKwh"
                  name="Lighting"
                  stackId="a"
                  fill={COLORS.lighting}
                />

                <Bar
                  dataKey="other"
                  name="Other"
                  stackId="a"
                  fill={COLORS.other}
                  radius={[4, 4, 0, 0]}
                />

              </BarChart>
            </Chart>
          )}

        </Card>


        {/* Solar vs Grid */}

        <Card title="Solar vs grid energy per day (kWh)">

          {daily.length === 0 ? (
            <Empty title="No energy data available" />
          ) : (
            <Chart>
              <BarChart
                data={daily.map((x) => ({
                  ...x,
                  d: dayLabel(x.day)
                }))}
              >
                <CartesianGrid {...GRID} />

                <XAxis
                  dataKey="d"
                  {...AXIS}
                />

                <YAxis {...AXIS} />

                <Tooltip {...TOOLTIP} />

                <Legend />

                <Bar
                  dataKey="gridKwh"
                  name="Grid"
                  stackId="a"
                  fill={COLORS.grid}
                />

                <Bar
                  dataKey="solarKwh"
                  name="Solar"
                  stackId="a"
                  fill={COLORS.solar}
                  radius={[4, 4, 0, 0]}
                />

              </BarChart>
            </Chart>
          )}

        </Card>


        {/* Water Usage */}

        <Card title="Water use - last 48 h (litres per hour)">

          {wh.loading ? (
            <Spinner />
          ) : wh.error && waterPoints.length === 0 ? (
            <ErrorBox
              message={wh.error}
              onRetry={wh.reload}
            />
          ) : waterPoints.length === 0 ? (
            <Empty title="No water data" />
          ) : (
            <Chart>
              <AreaChart
                data={waterPoints.map((p) => ({
                  ...p,
                  t: timeLabel(p.hourStart)
                }))}
              >
                <CartesianGrid {...GRID} />

                <XAxis
                  dataKey="t"
                  {...AXIS}
                  minTickGap={30}
                />

                <YAxis {...AXIS} />

                <Tooltip {...TOOLTIP} />

                <Area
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


        {/* Leakage Indicators */}

        <Card title="Leakage indicators">

          {leaks.loading && !leaks.data ? (
            <Spinner />
          ) : leaks.error && !leaks.data ? (
            <ErrorBox
              message={leaks.error}
              onRetry={leaks.reload}
            />
          ) : (
            <>

              {/* Leak Alerts */}

              {openLeakAnomalies.length > 0 ? (

                openLeakAnomalies.map((a) => (
                  <div
                    key={a._id}
                    className="mb-2 rounded-lg bg-red-500/10 p-2 text-xs text-red-500"
                  >
                    <b>
                      {a.building?.name ?? 'Unknown building'}
                    </b>
                    : {a.probableCause}
                  </div>
                ))

              ) : (

                <div className="mb-2 rounded-lg bg-emerald-500/10 p-2 text-xs text-emerald-600">
                  No open leak anomalies.
                </div>

              )}


              {/* Building Leakage Table */}

              <div className="overflow-x-auto">

                <table className="min-w-full text-sm">

                  <thead>
                    <tr>
                      <th className="th">Building</th>

                      <th className="th text-right">
                        L / day
                      </th>

                      <th className="th text-right">
                        Night (00-06) L / day
                      </th>

                      <th className="th text-right">
                        Night share
                      </th>
                    </tr>
                  </thead>


                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">

                    {buildingLeaks.length > 0 ? (

                      buildingLeaks.map((b) => (
                        <tr key={b.buildingId}>

                          <td className="td">
                            {b.name ?? 'Unknown'}
                          </td>

                          <td className="td text-right">
                            {fmt(b.litersPerDay ?? 0)}
                          </td>

                          <td className="td text-right">
                            {fmt(b.nightLitersPerDay ?? 0)}
                          </td>

                          <td className="td text-right">
                            {fmt(b.nightSharePct ?? 0, 1)}%
                          </td>

                        </tr>
                      ))

                    ) : (

                      <tr>
                        <td
                          colSpan={4}
                          className="td text-center text-slate-500"
                        >
                          No building leakage data available.
                        </td>
                      </tr>

                    )}

                  </tbody>

                </table>

              </div>


              <p className="mt-2 text-xs text-slate-500">
                A flat usage profile would put 25% of water
                in the night window; a much higher share
                suggests leakage.
              </p>

            </>
          )}

        </Card>

      </div>
    </>
  );
}
