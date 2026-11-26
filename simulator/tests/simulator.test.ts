import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'http';
import { AddressInfo } from 'net';
import { SimulatorEngine, DEMO_TOTAL_STEPS } from '../src/engine';
import { DEMO_EVENTS } from '../src/scenarios';
import { toPayload, postReadings } from '../src/client';
import { createControlServer, RuntimeStats } from '../src/control';
import { CAMPUS } from '../../database/seed/data/campusDefinition';

const SENSOR_COUNT = CAMPUS.reduce((s, b) => s + b.sensors.length, 0);
// Monday 2026-11-09 in India: 11:00 IST = 05:30 UTC ; 02:00 IST = Sun 20:30 UTC ; 13:00 IST = 07:30 UTC
const WEEKDAY_11AM = new Date('2026-11-09T05:30:00Z');
const NIGHT_2AM = new Date('2026-11-09T20:30:00Z'); // 02:00 IST on Tuesday
const SATURDAY_10AM = new Date('2026-11-14T04:30:00Z');

const val = (recs: ReturnType<SimulatorEngine['tick']>, code: string, suffix: string) => recs.find((r) => r.buildingCode === code && r.sensorSuffix === suffix)!.value;

describe('engine: realistic live readings', () => {
  it('emits exactly one finite, non-negative reading per sensor', () => {
    const recs = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60);
    expect(recs).toHaveLength(SENSOR_COUNT);
    expect(SENSOR_COUNT).toBeGreaterThanOrEqual(50);
    for (const r of recs) {
      expect(Number.isFinite(r.value)).toBe(true);
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.timestamp).toEqual(WEEKDAY_11AM);
    }
  });
  it('is deterministic for the same instant', () => {
    const a = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60).map((r) => r.value);
    const b = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60).map((r) => r.value);
    expect(a).toEqual(b);
  });
  it('shows the causal chain: working hours -> more occupancy, HVAC, lighting and electricity than at night', () => {
    const day = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60);
    const night = new SimulatorEngine().tick(NIGHT_2AM, 5 / 60);
    for (const [code, occ] of [['CSE', 'OCC-01'], ['ECE', 'OCC-01'], ['ADMIN', 'OCC-01']] as const) {
      expect(val(day, code, occ)).toBeGreaterThan(val(night, code, occ) * 5 + 1);
      expect(val(day, code, 'HVAC-01')).toBeGreaterThan(val(night, code, 'HVAC-01'));
      expect(val(day, code, 'ENERGY-01')).toBeGreaterThan(val(night, code, 'ENERGY-01'));
    }
    expect(val(day, 'CSE', 'LIGHT-01')).toBeGreaterThan(val(night, 'CSE', 'LIGHT-01'));
  });
  it('has lower occupancy on weekends than on weekdays', () => {
    const wk = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60);
    const we = new SimulatorEngine().tick(SATURDAY_10AM, 5 / 60);
    expect(val(we, 'CSE', 'OCC-01')).toBeLessThan(val(wk, 'CSE', 'OCC-01') / 3);
    expect(val(we, 'CSE', 'ENERGY-01')).toBeLessThan(val(wk, 'CSE', 'ENERGY-01'));
  });
  it('generates solar only in daylight and total power always covers HVAC + lighting', () => {
    const day = new SimulatorEngine().tick(new Date('2026-11-09T07:30:00Z'), 5 / 60); // 13:00 IST
    const night = new SimulatorEngine().tick(NIGHT_2AM, 5 / 60);
    expect(val(day, 'ADMIN', 'SOLAR-01')).toBeGreaterThan(3);
    expect(val(night, 'ADMIN', 'SOLAR-01')).toBe(0);
    for (const code of ['CSE', 'ECE', 'MECH', 'ADMIN']) {
      expect(val(day, code, 'ENERGY-01')).toBeGreaterThan(val(day, code, 'HVAC-01') + val(day, code, 'LIGHT-01') - 2);
    }
  });
  it('uses the campus clock, not the machine timezone (hostel activity peaks in the evening, not at night)', () => {
    const evening = new SimulatorEngine().tick(new Date('2026-11-09T13:30:00Z'), 5 / 60); // 19:00 IST
    const sleep = new SimulatorEngine().tick(new Date('2026-11-09T21:30:00Z'), 5 / 60); // 03:00 IST
    expect(val(evening, 'HOSTEL', 'WATER-01')).toBeGreaterThan(val(sleep, 'HOSTEL', 'WATER-01') * 3);
    // ...while headcount stays high at night (students asleep in the building)
    expect(val(sleep, 'HOSTEL', 'OCC-01')).toBeGreaterThan(val(evening, 'HOSTEL', 'OCC-01') * 0.5);
  });
});

describe('engine: fault injection', () => {
  it('hvac_after_hours empties the building but runs HVAC near full load, keeping the meter consistent', () => {
    const e = new SimulatorEngine();
    const before = e.tick(NIGHT_2AM, 5 / 60);
    e.inject('hvac_after_hours', 30, NIGHT_2AM.getTime());
    const after = e.tick(NIGHT_2AM, 5 / 60);
    const rated = CAMPUS.find((b) => b.code === 'CSE')!.energyProfile.hvacRatedKw;
    expect(val(after, 'CSE', 'HVAC-01')).toBeGreaterThanOrEqual(rated * 0.8);
    expect(val(after, 'CSE', 'HVAC-01')).toBeGreaterThan(val(before, 'CSE', 'HVAC-01') + 20);
    expect(val(after, 'CSE', 'OCC-01')).toBeLessThanOrEqual(2);
    expect(val(after, 'CSE', 'ENERGY-01')).toBeGreaterThan(val(before, 'CSE', 'ENERGY-01') + 15);
    expect(val(after, 'ECE', 'HVAC-01')).toBe(val(before, 'ECE', 'HVAC-01')); // other buildings untouched
  });
  it('water_leak adds a large continuous flow in the hostel and drains the tank faster', () => {
    const e = new SimulatorEngine();
    const normal = e.tick(NIGHT_2AM, 15);
    const leaking = new SimulatorEngine();
    leaking.inject('water_leak', 30, NIGHT_2AM.getTime());
    const leak = leaking.tick(NIGHT_2AM, 15);
    expect(val(leak, 'HOSTEL', 'WATER-01')).toBeGreaterThan(val(normal, 'HOSTEL', 'WATER-01') + 25);
    expect(val(leak, 'HOSTEL', 'WATER-TANK-01')).toBeLessThan(val(normal, 'HOSTEL', 'WATER-TANK-01'));
  });
  it('high_energy raises ECE HVAC (within rating), the meter and temperature', () => {
    const base = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60);
    const e = new SimulatorEngine();
    e.inject('high_energy', 30, WEEKDAY_11AM.getTime());
    const hot = e.tick(WEEKDAY_11AM, 5 / 60);
    const rated = CAMPUS.find((b) => b.code === 'ECE')!.energyProfile.hvacRatedKw;
    expect(val(hot, 'ECE', 'HVAC-01')).toBeGreaterThan(val(base, 'ECE', 'HVAC-01'));
    expect(val(hot, 'ECE', 'HVAC-01')).toBeLessThanOrEqual(rated * 1.1 + 0.01);
    expect(val(hot, 'ECE', 'ENERGY-01')).toBeGreaterThan(val(base, 'ECE', 'ENERGY-01') * 1.25);
    expect(val(hot, 'ECE', 'TEMP-01')).toBeGreaterThan(val(base, 'ECE', 'TEMP-01') + 2);
  });
  it('faults expire on their own and can be cleared', () => {
    const e = new SimulatorEngine();
    const t0 = NIGHT_2AM.getTime();
    e.inject('hvac_after_hours', 1, t0);
    expect(val(e.tick(new Date(t0 + 30_000), 5 / 60), 'CSE', 'HVAC-01')).toBeGreaterThan(20);
    expect(val(e.tick(new Date(t0 + 120_000), 5 / 60), 'CSE', 'HVAC-01')).toBeLessThan(5); // expired
    e.inject('water_leak', 30, t0);
    e.clear('manual');
    expect(e.activeScenarios).toHaveLength(0);
  });
});

describe('engine: demo day (time-lapse)', () => {
  it('plays 96 steps = 24 virtual hours, then stops itself', () => {
    const e = new SimulatorEngine();
    e.startDemo(Date.parse('2026-11-10T05:00:00Z'));
    let steps = 0;
    while (e.demoStep(new Date(), 2000)) steps++;
    expect(steps).toBe(DEMO_TOTAL_STEPS);
    expect(DEMO_TOTAL_STEPS).toBe(96);
    expect(e.demo.active).toBe(false);
    expect(e.activeScenarios).toHaveLength(0);
  });
  it('injects the three required events at their scheduled virtual times and removes them afterwards', () => {
    const e = new SimulatorEngine();
    e.startDemo(Date.parse('2026-11-10T05:00:00Z'));
    const activeAt: Record<string, string[]> = {};
    for (let step = 0; step < DEMO_TOTAL_STEPS; step++) {
      e.demoStep(new Date(), 2000);
      const vh = (step * 15) / 60;
      activeAt[vh.toFixed(2)] = e.activeScenarios.map((s) => s.scenario);
    }
    expect(DEMO_EVENTS.map((x) => x.scenario).sort()).toEqual(['high_energy', 'hvac_after_hours', 'water_leak']);
    expect(activeAt['3.00']).toEqual(['water_leak']);
    expect(activeAt['12.00']).toEqual(['high_energy']);
    expect(activeAt['21.00']).toEqual(['hvac_after_hours']);
    expect(activeAt['7.00']).toEqual([]);
    expect(activeAt['16.00']).toEqual([]);
  });
  it('follows the day cycle: occupancy and HVAC at midday far exceed 3 AM; solar only by day', () => {
    const e = new SimulatorEngine();
    e.startDemo(Date.parse('2026-11-10T05:00:00Z')); // a Tuesday
    const series: ReturnType<SimulatorEngine['tick']>[] = [];
    for (let s = 0; s < DEMO_TOTAL_STEPS; s++) series.push(e.demoStep(new Date(), 2000)!);
    const at = (h: number) => series[h * 4];
    expect(val(at(12), 'CSE', 'OCC-01')).toBeGreaterThan(val(at(3), 'CSE', 'OCC-01') * 10);
    expect(val(at(12), 'ADMIN', 'SOLAR-01')).toBeGreaterThan(3);
    expect(val(at(3), 'ADMIN', 'SOLAR-01')).toBe(0);
  });
  it('uses a working day even if started on a weekend', () => {
    const e = new SimulatorEngine();
    e.startDemo(Date.parse('2026-11-14T05:00:00Z')); // Saturday
    expect([1, 2, 3, 4, 5]).toContain(e.demo.dayOfWeek);
  });
  it('reports progress and per-event states', () => {
    const e = new SimulatorEngine();
    e.startDemo();
    for (let i = 0; i < 12; i++) e.demoStep(new Date(), 2000); // virtual 03:00 next
    const s = e.status();
    expect(s.mode).toBe('demo');
    expect(s.demo.virtualTime).toBe('03:00');
    expect(s.demo.events.find((x) => x.scenario === 'water_leak')!.state).toBe('active');
    expect(s.demo.events.find((x) => x.scenario === 'hvac_after_hours')!.state).toBe('pending');
  });
});

describe('client', () => {
  it('maps records to the ingestion API payload (sensorId = building code + suffix)', () => {
    const recs = new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60);
    const p = toPayload(recs);
    expect(p.readings).toHaveLength(SENSOR_COUNT);
    const r = p.readings.find((x) => x.sensorId === 'CSE-ENERGY-01')!;
    expect(r.timestamp).toBe(WEEKDAY_11AM.toISOString());
    expect(r.voltage).toBeGreaterThan(200);
    expect(r.powerFactor).toBeLessThanOrEqual(0.98);
    expect(p.readings.find((x) => x.sensorId === 'CSE-OCC-01')!.occupancyCount).toBeDefined();
  });
  it('never throws when the backend is unreachable', async () => {
    const r = await postReadings(new SimulatorEngine().tick(WEEKDAY_11AM, 5 / 60));
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe('control API', () => {
  let server: http.Server;
  let base = '';
  const engine = new SimulatorEngine();
  let demoStarts = 0;
  const stats: RuntimeStats = { startedAt: Date.now(), lastTickAt: null, sent: 0, failed: 0, lastError: null };
  const call = async (path: string, method = 'GET', body?: unknown, key: string | null = 'test_key') => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(key ? { 'x-api-key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  beforeAll(async () => {
    server = createControlServer(engine, stats, () => demoStarts++);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('serves /health without a key but protects /control/*', async () => {
    expect((await call('/health', 'GET', undefined, null)).status).toBe(200);
    expect((await call('/control/status', 'GET', undefined, null)).status).toBe(401);
    expect((await call('/control/status', 'GET', undefined, 'wrong')).status).toBe(401);
    expect((await call('/nope')).status).toBe(404);
  });
  it('reports status including scenario catalogue', async () => {
    const r = await call('/control/status');
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('live');
    expect((r.body.scenarios as unknown[]).length).toBe(3);
  });
  it('validates and applies fault injection', async () => {
    expect((await call('/control/inject', 'POST', { scenario: 'bogus' })).status).toBe(400);
    expect((await call('/control/inject', 'POST', { scenario: 'water_leak', durationMinutes: 9999 })).status).toBe(400);
    const ok = await call('/control/inject', 'POST', { scenario: 'water_leak', durationMinutes: 10 });
    expect(ok.status).toBe(200);
    expect(((await call('/control/status')).body.injected as unknown[]).length).toBe(1);
    expect((await call('/control/clear', 'POST', {})).status).toBe(200);
    expect(((await call('/control/status')).body.injected as unknown[]).length).toBe(0);
  });
  it('starts and stops the demo, and blocks manual faults while it runs', async () => {
    const s = await call('/control/demo/start', 'POST', {});
    expect(s.body.mode).toBe('demo');
    expect(demoStarts).toBe(1);
    expect((await call('/control/inject', 'POST', { scenario: 'water_leak' })).status).toBe(409);
    expect((await call('/control/demo/stop', 'POST', {})).body.mode).toBe('live');
  });
});
