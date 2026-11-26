import { Anomaly, Building, EnergyConsumption, Recommendation, WaterConsumption } from '../models';
import { env } from '../config/env';
import { round } from '../lib/time';
import { estimateWaste, EnergyRow } from './analyticsService';
import { dailyTotals, totalsBetween, waterTotalsBetween } from './energyService';
import { getThresholds } from './settingsService';

export async function campusReport(from: Date, to: Date) {
  const [buildings, energyTotals, waterTotals, daily, anomalies, recs, thresholds] = await Promise.all([
    Building.find().sort({ name: 1 }).lean(),
    totalsBetween(from, to),
    waterTotalsBetween(from, to),
    dailyTotals(from, to),
    Anomaly.find({ detectedAt: { $gte: from, $lt: to } }).lean(),
    Recommendation.find({ status: { $in: ['pending', 'accepted'] } }).populate('building', 'name code').lean(),
    getThresholds(),
  ]);
  const energyRows = (await EnergyConsumption.find({ hourStart: { $gte: from, $lt: to } }).sort({ hourStart: 1 }).lean()) as unknown as EnergyRow[];
  const waterRows = await WaterConsumption.find({ hourStart: { $gte: from, $lt: to } }).lean();

  const perBuilding = buildings.map((b) => {
    const rows = energyRows.filter((r) => String(r.building) === String(b._id));
    const waste = estimateWaste(rows, thresholds.lowOccupancyPct);
    const water = waterRows.filter((r) => String(r.building) === String(b._id)).reduce((s, r) => s + r.totalLiters, 0);
    const kwh = rows.reduce((s, r) => s + r.totalKwh, 0);
    return {
      code: b.code,
      name: b.name,
      energyKwh: round(kwh),
      hvacKwh: round(rows.reduce((s, r) => s + r.hvacKwh, 0)),
      lightingKwh: round(rows.reduce((s, r) => s + r.lightingKwh, 0)),
      solarKwh: round(rows.reduce((s, r) => s + r.solarGeneratedKwh, 0)),
      costInr: round(rows.reduce((s, r) => s + r.costInr, 0)),
      waterLiters: round(water),
      anomalies: anomalies.filter((a) => String(a.building) === String(b._id)).length,
      wasteKwh: waste.wasteKwh,
      wasteCostInr: round(waste.wasteKwh * env.electricityRate),
    };
  });
  const wasteKwh = perBuilding.reduce((s, b) => s + b.wasteKwh, 0);
  const bySeverity: Record<string, number> = {};
  const byType: Record<string, number> = {};
  for (const a of anomalies) {
    bySeverity[a.severity] = (bySeverity[a.severity] ?? 0) + 1;
    byType[a.type] = (byType[a.type] ?? 0) + 1;
  }
  const potentialMonthly = recs.reduce((s, r) => s + (r.estimatedMonthlySavingInr ?? 0), 0);
  return {
    generatedAt: new Date().toISOString(),
    period: { from: from.toISOString(), to: to.toISOString() },
    totals: {
      energyKwh: energyTotals.totalKwh,
      gridKwh: energyTotals.gridKwh,
      costInr: energyTotals.costInr,
      waterLiters: waterTotals.totalLiters,
      waterCostInr: waterTotals.costInr,
      solarKwh: energyTotals.solarKwh,
      solarContributionPct: energyTotals.totalKwh > 0 ? round((energyTotals.solarKwh / energyTotals.totalKwh) * 100, 1) : 0,
      peakDemandKw: energyTotals.peakDemandKw,
      co2Kg: round(energyTotals.gridKwh * env.co2KgPerKwh),
    },
    anomalies: {
      total: anomalies.length,
      open: anomalies.filter((a) => a.status === 'open' || a.status === 'investigating').length,
      bySeverity,
      byType,
    },
    waste: {
      kwh: round(wasteKwh),
      costInr: round(wasteKwh * env.electricityRate),
      pctOfEnergy: energyTotals.totalKwh > 0 ? round((wasteKwh / energyTotals.totalKwh) * 100, 1) : 0,
    },
    recommendations: {
      count: recs.length,
      potentialMonthlySavingInr: round(potentialMonthly),
      potentialKwhPerDay: round(recs.reduce((s, r) => s + (r.estimatedEnergySavingKwhPerDay ?? 0), 0)),
      top: recs
        .sort((a, b) => (b.estimatedMonthlySavingInr ?? 0) - (a.estimatedMonthlySavingInr ?? 0))
        .slice(0, 10)
        .map((r) => ({
          title: r.title,
          building: (r.building as unknown as { name?: string })?.name ?? '',
          priority: r.priority,
          monthlySavingInr: r.estimatedMonthlySavingInr,
          status: r.status,
        })),
    },
    buildings: perBuilding,
    daily,
  };
}

const esc = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (cells: unknown[]) => cells.map(esc).join(',');

export function reportToCsv(r: Awaited<ReturnType<typeof campusReport>>): string {
  const out: string[] = [];
  out.push(line(['CampusTwin AI - Campus Energy Report']));
  out.push(line(['Period from', r.period.from]));
  out.push(line(['Period to', r.period.to]));
  out.push(line(['Generated at', r.generatedAt]));
  out.push('');
  out.push(line(['Summary metric', 'Value']));
  for (const [k, v] of Object.entries(r.totals)) out.push(line([k, v]));
  out.push(line(['anomalies_total', r.anomalies.total]));
  out.push(line(['anomalies_open', r.anomalies.open]));
  out.push(line(['estimated_waste_kwh', r.waste.kwh]));
  out.push(line(['estimated_waste_cost_inr', r.waste.costInr]));
  out.push(line(['recommendations_open', r.recommendations.count]));
  out.push(line(['potential_monthly_saving_inr', r.recommendations.potentialMonthlySavingInr]));
  out.push('');
  out.push(line(['Building', 'Code', 'Energy kWh', 'HVAC kWh', 'Lighting kWh', 'Solar kWh', 'Cost INR', 'Water L', 'Anomalies', 'Est. waste kWh', 'Est. waste INR']));
  for (const b of r.buildings) out.push(line([b.name, b.code, b.energyKwh, b.hvacKwh, b.lightingKwh, b.solarKwh, b.costInr, b.waterLiters, b.anomalies, b.wasteKwh, b.wasteCostInr]));
  out.push('');
  out.push(line(['Day', 'Energy kWh', 'HVAC kWh', 'Lighting kWh', 'Solar kWh', 'Grid kWh', 'Cost INR', 'Peak demand kW']));
  for (const d of r.daily) out.push(line([d.day, d.totalKwh, d.hvacKwh, d.lightingKwh, d.solarKwh, d.gridKwh, d.costInr, d.peakDemandKw]));
  return out.join('\n');
}
