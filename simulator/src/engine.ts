import {
  generateTick,
  RawReadingRecord,
} from '../../database/seed/generators/generateReadings';
import { AnomalyEvent } from '../../database/seed/lib/anomalies';
import { CAMPUS } from '../../database/seed/data/campusDefinition';
import { campusClock } from '../../database/seed/lib/campusTime';
import { ActiveScenario, applyScenarios, DEMO_EVENTS, ScenarioId, SCENARIOS } from './scenarios';

export const DEMO_STEP_VIRTUAL_MINUTES = 15;
export const DEMO_TOTAL_STEPS = (24 * 60) / DEMO_STEP_VIRTUAL_MINUTES; // 96

export interface DemoState {
  active: boolean;
  step: number; // next step to emit (0..DEMO_TOTAL_STEPS)
  dayOfWeek: number;
  startedAt: number;
}

const noAnomalies = (): AnomalyEvent[] => [];

/**
 * Produces the live sensor readings. Stateless apart from the water-tank level
 * and the set of active fault scenarios. Normal ticks use the real campus
 * clock; the demo "time-lapse" replays a full virtual day (one step = 15
 * virtual minutes) while still stamping readings with the real current time.
 */
export class SimulatorEngine {
  readonly tankState = new Map<string, number>();
  private scenarios: ActiveScenario[] = [];
  demo: DemoState = { active: false, step: 0, dayOfWeek: 1, startedAt: 0 };

  constructor() {
    for (const b of CAMPUS) {
      if (b.waterProfile?.tankCapacityLiters) this.tankState.set(b.code, 85);
    }
  }

  get activeScenarios(): ActiveScenario[] {
    return this.scenarios;
  }

  inject(scenario: ScenarioId, durationMinutes: number, now = Date.now(), source: 'manual' | 'demo' = 'manual') {
    this.scenarios = this.scenarios.filter((s) => s.scenario !== scenario);
    const a: ActiveScenario = {
      scenario,
      buildingCode: SCENARIOS[scenario].buildingCode,
      until: source === 'demo' ? Infinity : now + durationMinutes * 60_000,
      source,
    };
    this.scenarios.push(a);
    return a;
  }

  clear(source?: 'manual' | 'demo') {
    this.scenarios = source ? this.scenarios.filter((s) => s.source !== source) : [];
  }

  private pruneExpired(now: number) {
    this.scenarios = this.scenarios.filter((s) => s.until > now);
  }

  /** One normal tick at real time `now`. */
  tick(now: Date, intervalMinutes: number): RawReadingRecord[] {
    this.pruneExpired(now.getTime());
    const records = generateTick({
      timestamp: now,
      dayIndex: Math.floor(now.getTime() / 86_400_000),
      noiseKey: Math.floor(now.getTime() / 1000),
      tankState: this.tankState,
      intervalMinutes,
      getAnomalies: noAnomalies,
    });
    return applyScenarios(records, this.scenarios, this.tankState, intervalMinutes);
  }

  startDemo(now = Date.now()) {
    const real = campusClock(new Date(now));
    // Use a working day for the demo so occupancy/HVAC patterns are the interesting ones.
    const dow = real.dayOfWeek === 0 || real.dayOfWeek === 6 ? 1 : real.dayOfWeek;
    this.clear();
    this.demo = { active: true, step: 0, dayOfWeek: dow, startedAt: now };
  }

  stopDemo() {
    this.demo.active = false;
    this.clear('demo');
  }

  /** Virtual campus time of the next demo step, as decimal hours (0-24). */
  virtualHour(step = this.demo.step): number {
    return (step * DEMO_STEP_VIRTUAL_MINUTES) / 60;
  }

  /** Emits one demo step (virtual time-lapse), stamped with real time `now`. Returns null when the day is over. */
  demoStep(now: Date, stepRealMs: number): RawReadingRecord[] | null {
    if (!this.demo.active) return null;
    if (this.demo.step >= DEMO_TOTAL_STEPS) {
      this.stopDemo();
      return null;
    }
    const vh = this.virtualHour();
    // schedule the injected events by virtual time
    for (const ev of DEMO_EVENTS) {
      const running = this.scenarios.some((s) => s.scenario === ev.scenario && s.source === 'demo');
      if (vh >= ev.startHour && vh < ev.endHour && !running) this.inject(ev.scenario, 0, now.getTime(), 'demo');
      if ((vh >= ev.endHour || vh < ev.startHour) && running) {
        this.scenarios = this.scenarios.filter((s) => !(s.scenario === ev.scenario && s.source === 'demo'));
      }
    }
    const hour = Math.floor(vh);
    const minute = Math.round((vh - hour) * 60);
    const records = generateTick({
      timestamp: now,
      dayIndex: Math.floor(this.demo.startedAt / 86_400_000),
      noiseKey: `demo-${this.demo.startedAt}-${this.demo.step}`,
      tankState: this.tankState,
      // a demo step represents 15 virtual minutes of water use
      intervalMinutes: DEMO_STEP_VIRTUAL_MINUTES,
      getAnomalies: noAnomalies,
      clock: { hour, minute, dayOfWeek: this.demo.dayOfWeek },
    });
    applyScenarios(records, this.scenarios, this.tankState, DEMO_STEP_VIRTUAL_MINUTES);
    void stepRealMs;
    this.demo.step++;
    return records;
  }

  status(now = Date.now()) {
    const vh = this.demo.active ? this.virtualHour(Math.min(this.demo.step, DEMO_TOTAL_STEPS)) : null;
    const hh = vh === null ? null : `${String(Math.floor(vh)).padStart(2, '0')}:${String(Math.round((vh % 1) * 60)).padStart(2, '0')}`;
    return {
      mode: this.demo.active ? 'demo' : 'live',
      demo: {
        active: this.demo.active,
        step: this.demo.step,
        totalSteps: DEMO_TOTAL_STEPS,
        progressPct: Math.round((this.demo.step / DEMO_TOTAL_STEPS) * 100),
        virtualTime: hh,
        events: DEMO_EVENTS.map((e) => ({
          scenario: e.scenario,
          label: e.label,
          state:
            !this.demo.active
              ? 'pending'
              : vh! >= e.endHour
                ? 'finished'
                : vh! >= e.startHour
                  ? 'active'
                  : 'pending',
        })),
      },
      injected: this.scenarios
        .filter((s) => s.source === 'manual')
        .map((s) => ({ scenario: s.scenario, buildingCode: s.buildingCode, endsInSeconds: Math.max(0, Math.round((s.until - now) / 1000)) })),
    };
  }
}
