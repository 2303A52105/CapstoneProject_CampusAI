import { env } from '../config/env';

export const HOUR_MS = 3600_000;
export const DAY_MS = 86400_000;

/** Campus-local clock parts (campus timezone = fixed UTC offset, default IST). */
export function campusParts(date: Date, offsetMin = env.campusUtcOffsetMinutes) {
  const local = new Date(date.getTime() + offsetMin * 60_000);
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes(), dayOfWeek: local.getUTCDay() };
}

/** Start (real UTC instant) of the campus-local day containing `date`. */
export function startOfCampusDay(date: Date, offsetMin = env.campusUtcOffsetMinutes): Date {
  const shifted = date.getTime() + offsetMin * 60_000;
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - offsetMin * 60_000);
}

/** Truncate to the start of the UTC hour (rollup bucket boundary). */
export function floorToHour(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

export function isWeekendLocal(date: Date): boolean {
  const d = campusParts(date).dayOfWeek;
  return d === 0 || d === 6;
}

export function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))));
  return s[idx];
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Campus hour-of-day label (0-23) and weekend flag for an hourly rollup bucket.
 * A UTC-hour bucket never lines up with a local clock hour in half-hour-offset
 * zones (IST), so the bucket is labelled by the local hour at its centre.
 * Live instants use the bucket that contains them, so both sides always agree.
 */
export function bucketLabel(hourStart: Date, offsetMin = env.campusUtcOffsetMinutes) {
  const p = campusParts(new Date(hourStart.getTime() + 30 * 60_000), offsetMin);
  return { hour: p.hour, weekend: p.dayOfWeek === 0 || p.dayOfWeek === 6 };
}
