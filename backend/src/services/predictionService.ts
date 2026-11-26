import { Types } from 'mongoose';
import { Building, EnergyConsumption, Prediction, WaterConsumption } from '../models';
import { PredictionHorizon, PredictionResource } from '../models/Prediction';
import { ApiError } from '../lib/errors';
import { HOUR_MS, floorToHour, round } from '../lib/time';
import { logger } from '../lib/logger';
import { mlRequest } from './mlClient';
import { realtime } from './realtime';
import { campusHourly, waterHourly } from './energyService';

export const HORIZON_HOURS: Record<PredictionHorizon, number> = { '1h': 1, '6h': 6, '24h': 24, '7d': 168 };

interface MlPoint {
  timestamp: string;
  value: number;
  low: number;
  high: number;
}
interface MlForecast {
  resource: PredictionResource;
  generated_at: string;
  horizon_hours: number;
  last_observation: string | null;
  model: { name: string; metrics: { mae: number; rmse: number; r2: number } & Record<string, unknown> };
  predictions: { building_code: string; series: MlPoint[] }[];
}

export interface ForecastPayload {
  resource: PredictionResource;
  horizon: PredictionHorizon;
  buildingId: string | null;
  generatedAt: string;
  lastObservation: string | null;
  model: { name: string; metrics: Record<string, unknown> };
  unit: string;
  forecast: { t: string; value: number; low: number; high: number }[];
  totalPredicted: number;
  byBuilding: { buildingId: string; code: string; name: string; total: number }[];
  history: { t: string; value: number }[];
}

export async function generateForecast(input: {
  resource: PredictionResource;
  horizon: PredictionHorizon;
  buildingId?: string;
}): Promise<ForecastPayload> {
  const buildings = await Building.find(input.buildingId ? { _id: input.buildingId } : {}).lean();
  if (!buildings.length) throw ApiError.notFound('Building not found');
  const ml = await mlRequest<MlForecast>('/predict', {
    method: 'POST',
    body: {
      resource: input.resource,
      horizon_hours: HORIZON_HOURS[input.horizon],
      building_codes: buildings.map((b) => b.code),
    },
  });
  const byCode = new Map(buildings.map((b) => [b.code, b]));
  const generatedAt = new Date(ml.generated_at);
  const docs = ml.predictions.flatMap((p) => {
    const b = byCode.get(p.building_code);
    if (!b) return [];
    return p.series.map((pt) => ({
      building: b._id,
      resource: input.resource,
      horizon: input.horizon,
      generatedAt,
      targetTimestamp: new Date(pt.timestamp),
      predictedValue: pt.value,
      confidenceLow: pt.low,
      confidenceHigh: pt.high,
      modelName: ml.model.name,
      modelMetrics: { mae: ml.model.metrics.mae, rmse: ml.model.metrics.rmse, r2: ml.model.metrics.r2 },
    }));
  });
  if (!docs.length) throw ApiError.conflict('The ML service returned no predictions for the requested scope');
  await Prediction.insertMany(docs);
  realtime.emit('prediction:updated', { resource: input.resource, horizon: input.horizon });
  return buildPayload(input.resource, input.horizon, input.buildingId ?? null, generatedAt, ml.model, ml.last_observation);
}

async function buildPayload(
  resource: PredictionResource,
  horizon: PredictionHorizon,
  buildingId: string | null,
  generatedAt: Date,
  model: { name: string; metrics: Record<string, unknown> },
  lastObservation: string | null
): Promise<ForecastPayload> {
  const filter: Record<string, unknown> = { resource, horizon, generatedAt };
  if (buildingId) filter.building = new Types.ObjectId(buildingId);
  const docs = await Prediction.find(filter).sort({ targetTimestamp: 1 }).lean();
  const buildings = await Building.find(buildingId ? { _id: buildingId } : {}).lean();
  const nameOf = new Map(buildings.map((b) => [String(b._id), b]));

  // Sum buildings per target hour; combine interval half-widths in quadrature.
  const bucket = new Map<number, { v: number; lo2: number; hi2: number }>();
  const totals = new Map<string, number>();
  for (const d of docs) {
    const t = d.targetTimestamp.getTime();
    const b = bucket.get(t) ?? { v: 0, lo2: 0, hi2: 0 };
    b.v += d.predictedValue;
    b.lo2 += (d.predictedValue - (d.confidenceLow ?? d.predictedValue)) ** 2;
    b.hi2 += ((d.confidenceHigh ?? d.predictedValue) - d.predictedValue) ** 2;
    bucket.set(t, b);
    totals.set(String(d.building), (totals.get(String(d.building)) ?? 0) + d.predictedValue);
  }
  const forecast = [...bucket.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => ({
      t: new Date(t).toISOString(),
      value: round(b.v),
      low: round(Math.max(0, b.v - Math.sqrt(b.lo2))),
      high: round(b.v + Math.sqrt(b.hi2)),
    }));

  const histTo = new Date(floorToHour(new Date()).getTime() + HOUR_MS);
  const histFrom = new Date(histTo.getTime() - 48 * HOUR_MS);
  const ids = buildingId ? [buildingId] : undefined;
  const history =
    resource === 'electricity'
      ? (await campusHourly(histFrom, histTo, ids)).map((h) => ({ t: h.hourStart, value: h.totalKwh }))
      : (await waterHourly(histFrom, histTo, buildingId ?? undefined)).map((h) => ({ t: h.hourStart, value: h.totalLiters }));

  return {
    resource,
    horizon,
    buildingId,
    generatedAt: generatedAt.toISOString(),
    lastObservation,
    model,
    unit: resource === 'electricity' ? 'kWh' : 'L',
    forecast,
    totalPredicted: round(forecast.reduce((s, f) => s + f.value, 0)),
    byBuilding: [...totals.entries()].map(([id, total]) => ({
      buildingId: id,
      code: nameOf.get(id)?.code ?? '',
      name: nameOf.get(id)?.name ?? '',
      total: round(total),
    })),
    history,
  };
}

/** Returns the most recent stored forecast set (null if none). */
export async function getLatestForecast(input: {
  resource: PredictionResource;
  horizon: PredictionHorizon;
  buildingId?: string;
}): Promise<ForecastPayload | null> {
  const filter: Record<string, unknown> = { resource: input.resource, horizon: input.horizon };
  if (input.buildingId) filter.building = new Types.ObjectId(input.buildingId);
  const latest = await Prediction.findOne(filter).sort({ generatedAt: -1 }).lean();
  if (!latest) return null;
  return buildPayload(
    input.resource,
    input.horizon,
    input.buildingId ?? null,
    latest.generatedAt,
    { name: latest.modelName, metrics: latest.modelMetrics as unknown as Record<string, unknown> },
    null
  );
}

/** Use a stored forecast if it is fresh enough, otherwise ask the ML service for a new one. */
export async function ensureForecast(
  input: { resource: PredictionResource; horizon: PredictionHorizon; buildingId?: string },
  maxAgeMs = 30 * 60_000,
  force = false
): Promise<ForecastPayload> {
  if (!force) {
    const existing = await getLatestForecast(input);
    if (existing && Date.now() - new Date(existing.generatedAt).getTime() < maxAgeMs && existing.forecast.length) {
      return existing;
    }
  }
  return generateForecast(input);
}

/** Predicted electricity for the next N hours, per building (latest 24h forecast set). */
export async function predictedNextHours(hours = 24): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const latest = await Prediction.findOne({ resource: 'electricity', horizon: '24h' }).sort({ generatedAt: -1 }).lean();
  if (!latest) return out;
  const from = floorToHour(new Date());
  const to = new Date(from.getTime() + hours * HOUR_MS);
  const docs = await Prediction.find({
    resource: 'electricity',
    horizon: '24h',
    generatedAt: latest.generatedAt,
    targetTimestamp: { $gte: from, $lt: to },
  }).lean();
  for (const d of docs) out.set(String(d.building), (out.get(String(d.building)) ?? 0) + d.predictedValue);
  return out;
}

/** Fills `actualValue` on predictions whose target hour has passed, enabling accuracy tracking. */
export async function backfillActuals(): Promise<number> {
  const cutoff = new Date(floorToHour(new Date()).getTime() - HOUR_MS);
  const pending = await Prediction.find({ actualValue: { $exists: false }, targetTimestamp: { $lt: cutoff } })
    .limit(5000)
    .lean();
  if (!pending.length) return 0;
  const hours = [...new Set(pending.map((p) => p.targetTimestamp.getTime()))].map((t) => new Date(t));
  const [en, wa] = await Promise.all([
    EnergyConsumption.find({ hourStart: { $in: hours } }).lean(),
    WaterConsumption.find({ hourStart: { $in: hours } }).lean(),
  ]);
  const eMap = new Map(en.map((r) => [`${r.building}:${r.hourStart.getTime()}`, r.totalKwh]));
  const wMap = new Map(wa.map((r) => [`${r.building}:${r.hourStart.getTime()}`, r.totalLiters]));
  const ops = [];
  for (const p of pending) {
    const key = `${p.building}:${p.targetTimestamp.getTime()}`;
    const actual = p.resource === 'electricity' ? eMap.get(key) : wMap.get(key);
    if (actual !== undefined) ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: { actualValue: actual } } } });
  }
  if (ops.length) await Prediction.bulkWrite(ops as never[]);
  return ops.length;
}

export async function pruneOldPredictions(days = 3): Promise<void> {
  await Prediction.deleteMany({ generatedAt: { $lt: new Date(Date.now() - days * 86400_000) } });
}

/** Predicted-vs-actual pairs for elapsed target hours, with error statistics. */
export async function accuracy(input: { resource: PredictionResource; buildingId?: string; hours?: number }) {
  const since = new Date(Date.now() - (input.hours ?? 72) * HOUR_MS);
  const filter: Record<string, unknown> = {
    resource: input.resource,
    actualValue: { $exists: true },
    targetTimestamp: { $gte: since },
  };
  if (input.buildingId) filter.building = new Types.ObjectId(input.buildingId);
  const docs = await Prediction.find(filter).sort({ targetTimestamp: 1, generatedAt: -1 }).lean();
  // keep the newest forecast per (building, target hour)
  const seen = new Set<string>();
  const byHour = new Map<number, { p: number; a: number }>();
  let absErr = 0;
  let sqErr = 0;
  let sumActual = 0;
  let n = 0;
  for (const d of docs) {
    const k = `${d.building}:${d.targetTimestamp.getTime()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const t = d.targetTimestamp.getTime();
    const cur = byHour.get(t) ?? { p: 0, a: 0 };
    cur.p += d.predictedValue;
    cur.a += d.actualValue ?? 0;
    byHour.set(t, cur);
    const e = d.predictedValue - (d.actualValue ?? 0);
    absErr += Math.abs(e);
    sqErr += e * e;
    sumActual += d.actualValue ?? 0;
    n++;
  }
  return {
    samples: n,
    mae: n ? round(absErr / n) : null,
    rmse: n ? round(Math.sqrt(sqErr / n)) : null,
    wmapePct: sumActual > 0 ? round((absErr / sumActual) * 100, 1) : null,
    series: [...byHour.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([t, v]) => ({ t: new Date(t).toISOString(), predicted: round(v.p), actual: round(v.a) })),
  };
}

export async function safeGenerateCampusForecast(): Promise<void> {
  try {
    await generateForecast({ resource: 'electricity', horizon: '24h' });
  } catch (e) {
    logger.debug('Scheduled forecast skipped', (e as Error).message);
  }
}
