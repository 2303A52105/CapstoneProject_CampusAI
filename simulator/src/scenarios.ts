import { RawReadingRecord } from '../../database/seed/generators/generateReadings';
import { CAMPUS } from '../../database/seed/data/campusDefinition';
import { nextTankLevelPct } from '../../database/seed/lib/energyModel';

export type ScenarioId = 'hvac_after_hours' | 'water_leak' | 'high_energy';

export const SCENARIOS: Record<ScenarioId, { buildingCode: string; title: string; description: string }> = {
  hvac_after_hours: {
    buildingCode: 'CSE',
    title: 'Computer lab HVAC left ON after closing',
    description: 'CSE Block: HVAC keeps running at high load while the building is empty.',
  },
  water_leak: {
    buildingCode: 'HOSTEL',
    title: 'Water leakage in hostel',
    description: 'Hostel Block: abnormal continuous water flow; the tank drains faster than normal.',
  },
  high_energy: {
    buildingCode: 'ECE',
    title: 'Unexpected high energy consumption in engineering block',
    description: 'ECE Block: HVAC and equipment load far above normal for the hour.',
  },
};

export interface ActiveScenario {
  scenario: ScenarioId;
  buildingCode: string;
  /** epoch ms (real time) at which the injected fault ends; for demo events: Infinity until the demo removes it. */
  until: number;
  source: 'manual' | 'demo';
}

const blueprint = (code: string) => CAMPUS.find((b) => b.code === code)!;

const find = (records: RawReadingRecord[], code: string, suffix: string) =>
  records.find((r) => r.buildingCode === code && r.sensorSuffix === suffix);

const r2 = (n: number) => Number(n.toFixed(2));

/**
 * Applies fault scenarios on top of the normally generated readings, keeping
 * the physical relationships intact (meter = baseload + HVAC + ...): whenever a
 * component is changed, the building's meters are changed by the same delta.
 * Mutates and returns `records`.
 */
export function applyScenarios(
  records: RawReadingRecord[],
  active: ActiveScenario[],
  tankState: Map<string, number>,
  intervalMinutes: number
): RawReadingRecord[] {
  for (const a of active) {
    switch (a.scenario) {
      case 'hvac_after_hours': {
        const code = a.buildingCode;
        const rated = blueprint(code).energyProfile.hvacRatedKw;
        // Building is effectively empty...
        for (const r of records) {
          if (r.buildingCode === code && r.category === 'occupancy') {
            r.value = Math.round(r.value * 0.03);
            r.occupancyCount = r.value;
          }
        }
        // ...yet HVAC runs at ~85% of rated load.
        const hvac = find(records, code, 'HVAC-01');
        if (hvac) {
          const forced = rated * 0.85;
          const delta = forced - hvac.value;
          hvac.value = r2(forced);
          hvac.isOn = true;
          const sub = find(records, code, 'HVAC-02');
          if (sub) {
            sub.value = r2(forced * 0.3);
            sub.isOn = true;
          }
          const meter = find(records, code, 'ENERGY-01');
          if (meter && delta > 0) meter.value = r2(meter.value + delta);
          const subMeter = find(records, code, 'ENERGY-02');
          if (subMeter && delta > 0) subMeter.value = r2(subMeter.value + 0.28 * delta);
        }
        break;
      }
      case 'water_leak': {
        const code = a.buildingCode;
        const flow = find(records, code, 'WATER-01');
        if (flow) {
          const extraLpm = 32;
          flow.value = r2(flow.value + extraLpm);
          const tank = find(records, code, 'WATER-TANK-01');
          const cap = blueprint(code).waterProfile?.tankCapacityLiters ?? 20000;
          if (tank) {
            const level = nextTankLevelPct(tank.value, extraLpm * intervalMinutes, cap);
            tank.value = r2(level);
            tankState.set(code, level);
          }
        }
        break;
      }
      case 'high_energy': {
        const code = a.buildingCode;
        const rated = blueprint(code).energyProfile.hvacRatedKw;
        const hvac = find(records, code, 'HVAC-01');
        const meter = find(records, code, 'ENERGY-01');
        if (hvac && meter) {
          const newHvac = Math.min(Math.max(hvac.value, rated * 0.55) * 1.6, rated * 1.1);
          const extraEquipment = meter.value * 0.3;
          const delta = newHvac - hvac.value + extraEquipment;
          hvac.value = r2(newHvac);
          hvac.isOn = true;
          meter.value = r2(meter.value + Math.max(delta, 0));
          const subMeter = find(records, code, 'ENERGY-02');
          if (subMeter) subMeter.value = r2(subMeter.value + 0.28 * Math.max(delta, 0));
        }
        // Rooms run hot while the unit is overloaded
        for (const r of records) {
          if (r.buildingCode === code && r.category === 'temperature') r.value = r2(r.value + 2.5);
        }
        break;
      }
    }
  }
  return records;
}

/** The three events injected during the demo day (virtual campus-local hours). */
export const DEMO_EVENTS: { scenario: ScenarioId; startHour: number; endHour: number; label: string }[] = [
  { scenario: 'water_leak', startHour: 2, endHour: 5, label: 'Event 2: water leakage in hostel (02:00-05:00)' },
  { scenario: 'high_energy', startHour: 11, endHour: 14, label: 'Event 3: unexpected high energy in engineering block (11:00-14:00)' },
  { scenario: 'hvac_after_hours', startHour: 20.5, endHour: 23.5, label: 'Event 1: computer lab HVAC ON after closing (20:30-23:30)' },
];
