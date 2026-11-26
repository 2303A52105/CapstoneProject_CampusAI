import { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api, download } from '../api/client';
import { Card, ErrorBox, KpiCard, PageHeader, Spinner } from '../components/ui';
import { fmt, inr, typeLabel } from '../lib/format';

interface Report {
  generatedAt: string; period: { from: string; to: string };
  totals: { energyKwh: number; gridKwh: number; costInr: number; waterLiters: number; waterCostInr: number; solarKwh: number; solarContributionPct: number; peakDemandKw: number; co2Kg: number };
  anomalies: { total: number; open: number; bySeverity: Record<string, number>; byType: Record<string, number> };
  waste: { kwh: number; costInr: number; pctOfEnergy: number };
  recommendations: { count: number; potentialMonthlySavingInr: number; potentialKwhPerDay: number; top: { title: string; building: string; priority: string; monthlySavingInr: number; status: string }[] };
  buildings: { code: string; name: string; energyKwh: number; hvacKwh: number; lightingKwh: number; solarKwh: number; costInr: number; waterLiters: number; anomalies: number; wasteKwh: number; wasteCostInr: number }[];
  daily: { day: string; totalKwh: number; costInr: number; peakDemandKw: number }[];
}

const toDateInput = (d: Date) => d.toISOString().slice(0, 10);

export default function Reports() {
  const [from, setFrom] = useState(toDateInput(new Date(Date.now() - 7 * 86400000)));
  const [to, setTo] = useState(toDateInput(new Date()));
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qs = `from=${new Date(`${from}T00:00:00`).toISOString()}&to=${new Date(`${to}T23:59:59`).toISOString()}`;

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      setReport(await api<Report>(`/reports/campus?${qs}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function csv() {
    try {
      await download(`/reports/campus?${qs}&format=csv`, `campustwin-report-${from}_${to}.csv`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="print:hidden"><PageHeader title="Campus energy report" subtitle="Generate a summary for any date range, then export to CSV or print / save as PDF" /></div>
      <Card className="mb-4 print:hidden">
        <div className="flex flex-wrap items-end gap-3">
          <div><label className="label" htmlFor="from">From</label><input id="from" type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
          <div><label className="label" htmlFor="to">To</label><input id="to" type="date" className="input" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
          <button className="btn-primary" onClick={generate} disabled={busy}>{busy ? 'Generating...' : 'Generate report'}</button>
          <button className="btn-secondary" onClick={csv}><Download className="h-4 w-4" /> Export CSV</button>
          <button className="btn-secondary" onClick={() => window.print()} disabled={!report}><Printer className="h-4 w-4" /> Print / PDF</button>
        </div>
        {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      </Card>
      {busy && <Spinner label="Building report..." />}
      {!report && !busy && <Card><div className="py-12 text-center text-sm text-slate-500">Pick a date range and press <b>Generate report</b>.</div></Card>}
      {report && !busy && (
        <div className="space-y-4">
          <div className="text-sm text-slate-500">CampusTwin AI report · {new Date(report.period.from).toLocaleDateString()} - {new Date(report.period.to).toLocaleDateString()} · generated {new Date(report.generatedAt).toLocaleString()}</div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="Total energy" value={fmt(report.totals.energyKwh)} unit="kWh" sub={`Grid ${fmt(report.totals.gridKwh)} kWh · peak ${fmt(report.totals.peakDemandKw)} kW`} />
            <KpiCard label="Electricity cost" value={inr(report.totals.costInr)} sub={`CO₂ ≈ ${fmt(report.totals.co2Kg)} kg`} accent="#8b5cf6" />
            <KpiCard label="Total water" value={fmt(report.totals.waterLiters)} unit="L" sub={`${inr(report.totals.waterCostInr)}`} accent="#06b6d4" />
            <KpiCard label="Solar contribution" value={fmt(report.totals.solarContributionPct, 1)} unit="%" sub={`${fmt(report.totals.solarKwh)} kWh generated`} accent="#f59e0b" />
            <KpiCard label="Anomalies" value={report.anomalies.total} sub={`${report.anomalies.open} still open · ${Object.entries(report.anomalies.bySeverity).map(([s, n]) => `${n} ${s}`).join(', ') || 'none'}`} accent="#ef4444" />
            <KpiCard label="Estimated waste" value={fmt(report.waste.kwh)} unit="kWh" sub={`${inr(report.waste.costInr)} · ${fmt(report.waste.pctOfEnergy, 1)}% of energy`} accent="#f59e0b" />
            <KpiCard label="Open recommendations" value={report.recommendations.count} sub={`${fmt(report.recommendations.potentialKwhPerDay, 1)} kWh/day potential`} accent="#10b981" />
            <KpiCard label="Potential savings" value={inr(report.recommendations.potentialMonthlySavingInr)} sub="per month (upper bound)" accent="#10b981" />
          </div>
          <Card title="By building" className="overflow-x-auto">
            <table className="min-w-full text-sm"><thead><tr>{['Building', 'Energy kWh', 'HVAC kWh', 'Lighting kWh', 'Solar kWh', 'Cost', 'Water L', 'Anomalies', 'Est. waste kWh'].map((h) => <th key={h} className="th whitespace-nowrap">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{report.buildings.map((b) => <tr key={b.code}><td className="td font-medium">{b.name}</td><td className="td">{fmt(b.energyKwh)}</td><td className="td">{fmt(b.hvacKwh)}</td><td className="td">{fmt(b.lightingKwh)}</td><td className="td">{fmt(b.solarKwh)}</td><td className="td">{inr(b.costInr)}</td><td className="td">{fmt(b.waterLiters)}</td><td className="td">{b.anomalies}</td><td className="td">{fmt(b.wasteKwh)}</td></tr>)}</tbody></table>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Daily totals"><table className="min-w-full text-sm"><thead><tr><th className="th">Day</th><th className="th text-right">kWh</th><th className="th text-right">Cost</th><th className="th text-right">Peak kW</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{report.daily.map((d) => <tr key={d.day}><td className="td">{d.day}</td><td className="td text-right">{fmt(d.totalKwh)}</td><td className="td text-right">{inr(d.costInr)}</td><td className="td text-right">{fmt(d.peakDemandKw)}</td></tr>)}</tbody></table></Card>
            <Card title="Top recommendations"><ul className="space-y-2 text-sm">{report.recommendations.top.map((r, i) => <li key={i}><div className="font-medium">{r.title}</div><div className="text-xs text-slate-500">{typeLabel(r.priority)} priority · {inr(r.monthlySavingInr)}/month · {r.status}</div></li>)}{!report.recommendations.top.length && <li className="text-slate-500">None</li>}</ul></Card>
          </div>
        </div>
      )}
    </>
  );
}
