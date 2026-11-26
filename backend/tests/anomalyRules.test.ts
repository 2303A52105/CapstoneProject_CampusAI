import { describe, expect, it } from 'vitest';
import { detectForBuilding } from '../src/services/anomalyService';
import { DEFAULT_THRESHOLDS } from '../src/services/settingsService';
import type { BuildingLive } from '../src/services/liveState';

const T = DEFAULT_THRESHOLDS;
const live = (o: Partial<BuildingLive> = {}): BuildingLive => ({
  buildingId: 'b1', code: 'CSE', name: 'CSE', type: 'cs_block', updatedAt: new Date().toISOString(), isStale: false,
  powerKw: 60, hvacKw: 28, lightingKw: 3, solarKw: 0, waterLpm: 0, tankLevelPct: null, occupancy: 45, occupancyTotal: 180,
  temperature: 27, humidity: 60, co2: null, hvacOn: true, lightsOn: true, hasHVAC: true, hasSolar: false, hasWater: false, ...o,
});
const base = (o: Record<string, number> = {}) => ({ n: 6, hvacHigh: 30, occ: 45, power: 62, hvac: 28, lighting: 3.2, water: 0, solar: 0, ...o });
const OCC_REF = 50;
const types = (d: ReturnType<typeof detectForBuilding>) => d.map((x) => x.type);

describe('anomaly rules', () => {
  it('flags nothing for ordinary busy-hour operation', () => {
    expect(detectForBuilding(live(), base(), OCC_REF, T)).toEqual([]);
  });

  it('does not flag weather-driven HVAC variation inside the normal upper edge (regression: weekend false positives)', () => {
    // building empty on a weekend morning, HVAC 17 kW; same hour has been seen as high as 24 kW on hot days
    const d = detectForBuilding(live({ occupancy: 3, hvacKw: 17, powerKw: 30 }), base({ n: 2, hvac: 8.5, hvacHigh: 24, occ: 3, power: 27 }), OCC_REF, T);
    expect(types(d)).not.toContain('hvac_waste');
  });

  it('flags HVAC running at night in an empty building as critical', () => {
    const d = detectForBuilding(live({ occupancy: 1, hvacKw: 32, powerKw: 44 }), base({ hvac: 0, hvacHigh: 0, occ: 1, power: 12 }), OCC_REF, T);
    const hvac = d.find((x) => x.type === 'hvac_waste');
    expect(hvac?.severity).toBe('critical');
    expect(hvac?.observed).toBe(32);
    expect(hvac?.deviationPct).toBeLessThanOrEqual(999);
  });

  it('flags HVAC far above its normal upper edge during busy hours', () => {
    const d = detectForBuilding(live({ hvacKw: 52, powerKw: 90 }), base({ hvacHigh: 30 }), OCC_REF, T);
    expect(types(d)).toContain('hvac_waste');
  });

  it('tolerates more variation when the baseline has a single sample', () => {
    const l = live({ hvacKw: 44, powerKw: 76 }); // +47% over the upper edge of 30
    expect(types(detectForBuilding(l, base({ n: 1 }), OCC_REF, T))).not.toContain('hvac_waste');
    expect(types(detectForBuilding(l, base({ n: 6 }), OCC_REF, T))).toContain('hvac_waste');
  });

  it('flags a large electricity excess that HVAC cannot explain, as high_energy_usage', () => {
    const d = detectForBuilding(live({ powerKw: 110, hvacKw: 28 }), base({ n: 6 }), OCC_REF, T);
    const e = d.find((x) => x.type === 'high_energy_usage');
    expect(e).toBeDefined();
    expect(e!.deviationPct).toBeGreaterThan(35);
  });

  it('classifies excess power in an empty building as occupancy_mismatch', () => {
    const d = detectForBuilding(live({ occupancy: 1, powerKw: 45, hvacKw: 0 }), base({ hvac: 0, hvacHigh: 0, occ: 1, power: 14 }), OCC_REF, T);
    expect(types(d)).toContain('occupancy_mismatch');
  });

  it('flags lighting left on in an empty building', () => {
    const d = detectForBuilding(live({ occupancy: 0.5, lightingKw: 9, hvacKw: 0, powerKw: 14 }), base({ hvac: 0, hvacHigh: 0, occ: 1, power: 13, lighting: 0.4 }), OCC_REF, T);
    expect(types(d)).toContain('lighting_waste');
  });

  describe('water leak', () => {
    const hostel = (waterLpm: number) => live({ code: 'HOSTEL', hasHVAC: false, hvacKw: 0, hasWater: true, waterLpm, powerKw: 30 });
    const hb = (water: number) => base({ hvac: 0, hvacHigh: 0, power: 30, water });
    it('flags a leak at night (>> 2x normal)', () => {
      expect(types(detectForBuilding(hostel(37), hb(5.3), OCC_REF, T))).toContain('water_leak_suspected');
    });
    it('flags a leak riding on top of an evening usage peak (regression: was missed by the flat 2x rule)', () => {
      expect(types(detectForBuilding(hostel(76), hb(42), OCC_REF, T))).toContain('water_leak_suspected');
    });
    it('does not flag normal peak-hour variation', () => {
      expect(types(detectForBuilding(hostel(50), hb(42), OCC_REF, T))).not.toContain('water_leak_suspected');
    });
  });

  it('flags solar underperformance in daylight', () => {
    const d = detectForBuilding(live({ hasSolar: true, solarKw: 1, hvacKw: 28 }), base({ solar: 10 }), OCC_REF, T);
    expect(types(d)).toContain('solar_underperformance');
    expect(types(detectForBuilding(live({ hasSolar: true, solarKw: 9 }), base({ solar: 10 }), OCC_REF, T))).not.toContain('solar_underperformance');
  });

  it('respects a stricter user-configured threshold', () => {
    const l = live({ powerKw: 75, hvacKw: 28 }); // +21% over 62
    expect(types(detectForBuilding(l, base(), OCC_REF, T))).not.toContain('high_energy_usage');
    expect(types(detectForBuilding(l, base(), OCC_REF, { ...T, highEnergyDeviationPct: 15 }))).toContain('high_energy_usage');
  });
});
