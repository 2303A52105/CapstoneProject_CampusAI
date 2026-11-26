import { PipelineStage, Types } from 'mongoose';
import { EnergyConsumption, WaterConsumption } from '../models';
import { env } from '../config/env';
import { DAY_MS, HOUR_MS, round } from '../lib/time';

const tzString = () => {
  const m = env.campusUtcOffsetMinutes;
  const sign = m >= 0 ? '+' : '-';
  const a = Math.abs(m);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
};

const oid = (id: string) => new Types.ObjectId(id);

export interface HourlyPoint {
  hourStart: string;
  totalKwh: number;
  hvacKwh: number;
  lightingKwh: number;
  otherKwh: number;
  solarKwh: number;
  gridKwh: number;
  costInr: number;
  demandKw: number;
  peakKw: number;
  avgOccupancy: number;
  avgTemperature: number;
}

function matchEnergy(from: Date, to: Date, buildingIds?: string[]) {
  const m: Record<string, unknown> = { hourStart: { $gte: from, $lt: to } };
  if (buildingIds?.length) m.building = { $in: buildingIds.map(oid) };
  return m;
}

/** Campus (or subset) hourly energy series, summed across buildings. */
export async function campusHourly(from: Date, to: Date, buildingIds?: string[]): Promise<HourlyPoint[]> {
  const rows = await EnergyConsumption.aggregate([
    { $match: matchEnergy(from, to, buildingIds) },
    {
      $group: {
        _id: '$hourStart',
        totalKwh: { $sum: '$totalKwh' },
        hvacKwh: { $sum: '$hvacKwh' },
        lightingKwh: { $sum: '$lightingKwh' },
        solarKwh: { $sum: '$solarGeneratedKwh' },
        gridKwh: { $sum: '$gridDrawKwh' },
        costInr: { $sum: '$costInr' },
        demandKw: { $sum: '$avgPowerKw' },
        peakKw: { $sum: '$peakPowerKw' },
        avgOccupancy: { $sum: '$avgOccupancy' },
        avgTemperature: { $avg: '$avgTemperature' },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({
    hourStart: (r._id as Date).toISOString(),
    totalKwh: round(r.totalKwh),
    hvacKwh: round(r.hvacKwh),
    lightingKwh: round(r.lightingKwh),
    otherKwh: round(Math.max(r.totalKwh - r.hvacKwh - r.lightingKwh, 0)),
    solarKwh: round(r.solarKwh),
    gridKwh: round(r.gridKwh),
    costInr: round(r.costInr),
    demandKw: round(r.demandKw),
    peakKw: round(r.peakKw),
    avgOccupancy: round(r.avgOccupancy, 1),
    avgTemperature: round(r.avgTemperature, 1),
  }));
}

/** Daily (campus-local calendar day) totals. */
export async function dailyTotals(from: Date, to: Date, buildingIds?: string[]) {
  const rows = await EnergyConsumption.aggregate([
    { $match: matchEnergy(from, to, buildingIds) },
    {
      $group: {
        _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$hourStart', timezone: tzString() } }, hour: '$hourStart' },
        totalKwh: { $sum: '$totalKwh' },
        hvacKwh: { $sum: '$hvacKwh' },
        lightingKwh: { $sum: '$lightingKwh' },
        solarKwh: { $sum: '$solarGeneratedKwh' },
        gridKwh: { $sum: '$gridDrawKwh' },
        costInr: { $sum: '$costInr' },
        demandKw: { $sum: '$avgPowerKw' },
      },
    },
    {
      $group: {
        _id: '$_id.day',
        totalKwh: { $sum: '$totalKwh' },
        hvacKwh: { $sum: '$hvacKwh' },
        lightingKwh: { $sum: '$lightingKwh' },
        solarKwh: { $sum: '$solarKwh' },
        gridKwh: { $sum: '$gridKwh' },
        costInr: { $sum: '$costInr' },
        peakDemandKw: { $max: '$demandKw' },
        hours: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({
    day: r._id as string,
    totalKwh: round(r.totalKwh),
    hvacKwh: round(r.hvacKwh),
    lightingKwh: round(r.lightingKwh),
    solarKwh: round(r.solarKwh),
    gridKwh: round(r.gridKwh),
    costInr: round(r.costInr),
    peakDemandKw: round(r.peakDemandKw),
    hours: r.hours as number,
  }));
}

export interface EnergyTotals {
  totalKwh: number;
  hvacKwh: number;
  lightingKwh: number;
  solarKwh: number;
  gridKwh: number;
  costInr: number;
  peakDemandKw: number;
  hours: number;
}

export async function totalsBetween(from: Date, to: Date, buildingIds?: string[]): Promise<EnergyTotals> {
  const hourly = await campusHourly(from, to, buildingIds);
  return {
    totalKwh: round(hourly.reduce((s, h) => s + h.totalKwh, 0)),
    hvacKwh: round(hourly.reduce((s, h) => s + h.hvacKwh, 0)),
    lightingKwh: round(hourly.reduce((s, h) => s + h.lightingKwh, 0)),
    solarKwh: round(hourly.reduce((s, h) => s + h.solarKwh, 0)),
    gridKwh: round(hourly.reduce((s, h) => s + h.gridKwh, 0)),
    costInr: round(hourly.reduce((s, h) => s + h.costInr, 0)),
    peakDemandKw: round(Math.max(0, ...hourly.map((h) => h.demandKw))),
    hours: hourly.length,
  };
}

export interface WaterPoint {
  hourStart: string;
  totalLiters: number;
  avgFlowLpm: number;
  peakFlowLpm: number;
  tankLevelPct: number | null;
}

export async function waterHourly(from: Date, to: Date, buildingId?: string): Promise<WaterPoint[]> {
  const match: Record<string, unknown> = { hourStart: { $gte: from, $lt: to } };
  if (buildingId) match.building = oid(buildingId);
  const rows = await WaterConsumption.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$hourStart',
        totalLiters: { $sum: '$totalLiters' },
        avgFlowLpm: { $sum: '$avgFlowRateLpm' },
        peakFlowLpm: { $sum: '$peakFlowRateLpm' },
        tankLevelPct: { $avg: '$tankLevelPct' },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({
    hourStart: (r._id as Date).toISOString(),
    totalLiters: round(r.totalLiters),
    avgFlowLpm: round(r.avgFlowLpm),
    peakFlowLpm: round(r.peakFlowLpm),
    tankLevelPct: r.tankLevelPct == null ? null : round(r.tankLevelPct, 1),
  }));
}

export async function waterTotalsBetween(from: Date, to: Date, buildingId?: string) {
  const hourly = await waterHourly(from, to, buildingId);
  const totalLiters = round(hourly.reduce((s, h) => s + h.totalLiters, 0));
  return {
    totalLiters,
    costInr: round((totalLiters / 1000) * env.waterRatePerKl),
    peakFlowLpm: round(Math.max(0, ...hourly.map((h) => h.peakFlowLpm))),
    hours: hourly.length,
  };
}

/** Per-building totals over a window with the category split (HVAC / lighting / other). */
export async function breakdownByBuilding(from: Date, to: Date) {
  const rows = await EnergyConsumption.aggregate([
    { $match: { hourStart: { $gte: from, $lt: to } } },
    {
      $group: {
        _id: '$building',
        totalKwh: { $sum: '$totalKwh' },
        hvacKwh: { $sum: '$hvacKwh' },
        lightingKwh: { $sum: '$lightingKwh' },
        solarKwh: { $sum: '$solarGeneratedKwh' },
        costInr: { $sum: '$costInr' },
        peakKw: { $max: '$peakPowerKw' },
        hours: { $sum: 1 },
      },
    },
  ]);
  return rows.map((r) => ({
    buildingId: String(r._id),
    totalKwh: round(r.totalKwh),
    hvacKwh: round(r.hvacKwh),
    lightingKwh: round(r.lightingKwh),
    otherKwh: round(Math.max(r.totalKwh - r.hvacKwh - r.lightingKwh, 0)),
    solarKwh: round(r.solarKwh),
    costInr: round(r.costInr),
    peakKw: round(r.peakKw),
    hours: r.hours as number,
  }));
}

/** Hours with measurable HVAC / lighting load = runtime. */
export async function runtimeHours(from: Date, to: Date) {
  const pipeline: PipelineStage[] = [
    { $match: { hourStart: { $gte: from, $lt: to } } },
    {
      $group: {
        _id: null,
        hvacHours: { $sum: { $cond: [{ $gt: ['$hvacKwh', 0.2] }, 1, 0] } },
        lightingHours: { $sum: { $cond: [{ $gt: ['$lightingKwh', 0.2] }, 1, 0] } },
      },
    },
  ];
  const [r] = await EnergyConsumption.aggregate(pipeline);
  return { hvacBuildingHours: r?.hvacHours ?? 0, lightingBuildingHours: r?.lightingHours ?? 0 };
}

export function windowOf(days: number, now = new Date()) {
  return { from: new Date(now.getTime() - days * DAY_MS), to: new Date(now.getTime() + HOUR_MS) };
}
