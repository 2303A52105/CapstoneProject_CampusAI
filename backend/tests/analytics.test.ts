import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { anomalyPenaltyFor, combineScore, computeBuildingComponents, estimateWaste, EnergyRow, WaterRow } from '../src/services/analyticsService';
import { operatingHoursSaving } from '../src/services/simulationService';
import { bucketLabel, campusParts, floorToHour, startOfCampusDay, median, percentile } from '../src/lib/time';

const id = new Types.ObjectId();
/** 48 hourly rows: busy (occupancy 40) 02:30-12:30 UTC, empty otherwise. HVAC runs 10 kW busy / `idleHvac` when empty. */
function rows(idleHvac: number): EnergyRow[] {
  return Array.from({ length: 48 }, (_, i) => {
    const hourStart = new Date(Date.UTC(2026, 10, 9, 0) + i * 3600_000);
    const busy = i % 24 >= 3 && i % 24 < 13;
    return {
      building: id, hourStart, totalKwh: busy ? 40 : 12 + idleHvac, avgPowerKw: busy ? 40 : 12 + idleHvac, peakPowerKw: 45,
      hvacKwh: busy ? 10 : idleHvac, lightingKwh: busy ? 4 : 0.2, solarGeneratedKwh: 0, gridDrawKwh: 0, avgOccupancy: busy ? 40 : 1, costInr: 0,
    };
  });
}

describe('waste estimation', () => {
  it('counts HVAC + lighting used while empty, 85% as avoidable', () => {
    const w = estimateWaste(rows(6), 10);
    // 28 empty hours/2 days = 14 h/day; (6 + 0.2) kWh/h -> 0.85 x 6.2 x 14 = 73.8 kWh/day
    expect(w.wasteKwhPerDay).toBeGreaterThan(70);
    expect(w.wasteKwhPerDay).toBeLessThan(78);
    expect(w.lowOccupancyHours).toBe(28);
  });
  it('is ~zero when nothing runs while empty', () => {
    expect(estimateWaste(rows(0), 10).wastePct).toBeLessThan(0.02);
  });
  it('handles a building without occupancy data', () => {
    const r = rows(6).map((x) => ({ ...x, avgOccupancy: 0 }));
    expect(estimateWaste(r, 10).wasteKwh).toBe(0);
  });
});

describe('efficiency score', () => {
  it('scores a wasteful building lower than an efficient one', () => {
    const bad = computeBuildingComponents(rows(8), [], 0, 10).components;
    const good = computeBuildingComponents(rows(0), [], 0, 10).components;
    expect(good.waste).toBeGreaterThan(bad.waste);
    expect(good.energy!).toBeGreaterThan(bad.energy!);
    expect(good.hvac!).toBeGreaterThan(bad.hvac!);
  });
  it('re-normalises over the components that apply and subtracts the anomaly penalty', () => {
    const noOptional = { energy: 80, hvac: null, water: null, solar: null, waste: 60 };
    expect(combineScore(noOptional, 0)).toBeCloseTo((0.3 * 80 + 0.3 * 60) / 0.6, 1);
    expect(combineScore(noOptional, 10)).toBeCloseTo(60, 1);
    expect(combineScore({ energy: 100, hvac: 100, water: 100, solar: 100, waste: 100 }, 0)).toBe(100);
    expect(combineScore({ energy: 0, hvac: 0, water: 0, solar: 0, waste: 0 }, 20)).toBe(0); // clamped
  });
  it('caps the anomaly penalty', () => {
    expect(anomalyPenaltyFor(['critical', 'critical', 'critical', 'critical'])).toBe(15);
    expect(anomalyPenaltyFor(['low'])).toBe(0.5);
    expect(anomalyPenaltyFor([])).toBe(0);
  });
  it('rates a flat night water profile well and a night-heavy one poorly', () => {
    const mk = (nightLiters: number): WaterRow[] => Array.from({ length: 48 }, (_, i) => {
      const hourStart = new Date(Date.UTC(2026, 10, 9, 0) + i * 3600_000);
      const night = bucketLabel(hourStart).hour < 6;
      return { building: id, hourStart, totalLiters: night ? nightLiters : 100, avgFlowRateLpm: 1, peakFlowRateLpm: 1 };
    });
    const low = computeBuildingComponents(rows(0), mk(10), 0, 10).components.water!;
    const high = computeBuildingComponents(rows(0), mk(300), 0, 10).components.water!;
    expect(low).toBeGreaterThan(90);
    expect(high).toBeLessThan(30);
  });
});

describe('operating-hours model', () => {
  const profile = Array.from({ length: 24 }, (_, h) => (h >= 17 && h < 20 ? 30 - (h - 17) * 8 : 0));
  it('saves the load of the last minutes before closing (weekdays only = 5/7)', () => {
    // profile: h17=30, h18=22, h19=14 kWh. Closing 19:30, 60 min earlier = 30 min of hour 19 + 30 min of hour 18
    expect(operatingHoursSaving(profile, '19:30', 60)).toBeCloseTo(((14 * 0.5 + 22 * 0.5) * 5) / 7, 2);
    // closing exactly on the hour: the last hour entirely
    expect(operatingHoursSaving(profile, '19:00', 60)).toBeCloseTo((22 * 5) / 7, 2);
  });
  it('is zero for no shift', () => {
    expect(operatingHoursSaving(profile, '19:30', 0)).toBe(0);
  });
});

describe('campus time helpers', () => {
  it('uses the campus offset (IST = UTC+5:30), independent of the machine timezone', () => {
    const t = new Date('2026-11-14T03:33:00Z'); // 09:03 IST, Saturday
    expect(campusParts(t)).toEqual({ hour: 9, minute: 3, dayOfWeek: 6 });
  });
  it('finds the start of the campus-local day', () => {
    expect(startOfCampusDay(new Date('2026-11-14T03:33:00Z')).toISOString()).toBe('2026-11-13T18:30:00.000Z');
  });
  it('labels a UTC-hour bucket by the local hour at its centre, with weekend flag', () => {
    expect(bucketLabel(new Date('2026-11-14T03:00:00Z'))).toEqual({ hour: 9, weekend: true });
    expect(bucketLabel(new Date('2026-11-13T18:00:00Z'))).toEqual({ hour: 0, weekend: true }); // Saturday 00:00 IST
    expect(bucketLabel(new Date('2026-11-13T17:00:00Z'))).toEqual({ hour: 23, weekend: false }); // Friday 23:00 IST
  });
  it('floors to the UTC hour and computes simple statistics', () => {
    expect(floorToHour(new Date('2026-11-14T03:59:59Z')).toISOString()).toBe('2026-11-14T03:00:00.000Z');
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBeGreaterThanOrEqual(9);
  });
});
