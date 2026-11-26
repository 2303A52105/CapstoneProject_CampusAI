import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import bcrypt from 'bcryptjs';

/**
 * End-to-end API tests against a REAL MongoDB (database `campustwin_test`, wiped at start).
 * If MongoDB is not reachable the whole suite is skipped (and reports as skipped, not passed).
 */
const uri = process.env.MONGO_URI as string;
let dbOk = false;
try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 2500 });
  dbOk = true;
} catch {
  console.warn(`[tests] MongoDB not reachable at ${uri} - integration tests skipped`);
}

const d = describe.skipIf(!dbOk);

d('API integration', () => {
  let app: import('express').Express;
  let admin = '';
  let facility = '';
  let viewer = '';
  let buildingId = '';
  let hostelId = '';
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await mongoose.connection.dropDatabase();
    const m = await import('../src/models');
    const { ensureIndexes } = await import('../src/services/bootstrap');
    const { liveState } = await import('../src/services/liveState');
    const { createApp } = await import('../src/app');
    await ensureIndexes();

    const hash = await bcrypt.hash('Passw0rd!', 4);
    await m.User.create([
      { name: 'Admin', email: 'admin@t.local', passwordHash: hash, role: 'admin' },
      { name: 'Facility', email: 'facility@t.local', passwordHash: hash, role: 'facility_manager' },
      { name: 'Viewer', email: 'viewer@t.local', passwordHash: hash, role: 'viewer' },
      { name: 'Disabled', email: 'off@t.local', passwordHash: hash, role: 'viewer', isActive: false },
    ]);

    const eng = await m.Building.create({ name: 'Test Engineering', code: 'TENG', type: 'engineering_block', floors: 3, totalAreaSqm: 3000, maxOccupancy: 300, position3D: { x: 0, y: 0, z: 0 }, hasHVAC: true, hasSolar: true, operatingHours: { start: '08:00', end: '18:00' } });
    const host = await m.Building.create({ name: 'Test Hostel', code: 'THOS', type: 'hostel', floors: 2, totalAreaSqm: 2000, maxOccupancy: 200, position3D: { x: 40, y: 0, z: 0 }, hasHVAC: false, operatingHours: { start: '00:00', end: '23:59' } });
    buildingId = String(eng._id);
    hostelId = String(host._id);
    const room = await m.Room.create({ building: eng._id, name: 'Lab 1', floor: 1, type: 'lab', areaSqm: 80, maxCapacity: 40 });

    const mk = (sensorId: string, building: Types.ObjectId, category: string, unit: string, extra: object = {}) => m.Sensor.create({ sensorId, building, category, unit, ...extra });
    const sensors = [
      await mk('TENG-ENERGY-01', eng._id, 'energy_meter', 'kW'),
      await mk('TENG-HVAC-01', eng._id, 'hvac', 'kW'),
      await mk('TENG-LIGHT-01', eng._id, 'lighting', 'kW'),
      await mk('TENG-OCC-01', eng._id, 'occupancy', 'people', { room: room._id }),
      await mk('TENG-SOLAR-01', eng._id, 'solar_inverter', 'kW', { metadata: { ratedKw: 10 } }),
      await mk('THOS-ENERGY-01', host._id, 'energy_meter', 'kW'),
      await mk('THOS-WATER-01', host._id, 'water_flow', 'L/min'),
    ];
    sensors.forEach((s) => (ids[s.sensorId] = String(s._id)));

    // 5 days of hourly rollups ending now: busy 03:00-13:00 UTC on weekdays, empty otherwise
    const end = Math.floor(Date.now() / 3600_000) * 3600_000;
    const rows = [];
    const wrows = [];
    for (let i = 119; i >= 0; i--) {
      const hourStart = new Date(end - i * 3600_000);
      const hr = hourStart.getUTCHours();
      const busy = hr >= 3 && hr < 13;
      rows.push(
        { building: eng._id, hourStart, totalKwh: busy ? 50 : 14, avgPowerKw: busy ? 50 : 14, peakPowerKw: busy ? 55 : 15, hvacKwh: busy ? 25 : 2, lightingKwh: busy ? 5 : 0.5, solarGeneratedKwh: hr >= 1 && hr < 12 ? 6 : 0, gridDrawKwh: busy ? 44 : 14, avgOccupancy: busy ? 40 : 1, avgTemperature: 28, costInr: (busy ? 44 : 14) * 8 },
        { building: host._id, hourStart, totalKwh: 20, avgPowerKw: 20, peakPowerKw: 22, hvacKwh: 0, lightingKwh: 3, solarGeneratedKwh: 0, gridDrawKwh: 20, avgOccupancy: 60, avgTemperature: 27, costInr: 160 }
      );
      wrows.push({ building: host._id, hourStart, totalLiters: 600, avgFlowRateLpm: 10, peakFlowRateLpm: 14 });
    }
    await m.EnergyConsumption.insertMany(rows);
    await m.WaterConsumption.insertMany(wrows);
    await liveState.load();
    app = createApp();

    const login = async (email: string) => (await request(app).post('/api/auth/login').send({ email, password: 'Passw0rd!' })).body.token as string;
    admin = await login('admin@t.local');
    facility = await login('facility@t.local');
    viewer = await login('viewer@t.local');
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  describe('authentication & roles', () => {
    it('logs in with valid credentials and returns a JWT + user', async () => {
      const r = await request(app).post('/api/auth/login').send({ email: 'ADMIN@t.local', password: 'Passw0rd!' });
      expect(r.status).toBe(200);
      expect(r.body.token).toMatch(/^eyJ/);
      expect(r.body.user).toMatchObject({ email: 'admin@t.local', role: 'admin' });
      expect(JSON.stringify(r.body)).not.toContain('passwordHash');
    });
    it('rejects a wrong password, an unknown user and a disabled user with the same message', async () => {
      for (const body of [{ email: 'admin@t.local', password: 'nope' }, { email: 'ghost@t.local', password: 'x' }, { email: 'off@t.local', password: 'Passw0rd!' }]) {
        const r = await request(app).post('/api/auth/login').send(body);
        expect(r.status).toBe(401);
        expect(r.body.error.message).toBe('Invalid email or password');
      }
    });
    it('validates the login body', async () => {
      const r = await request(app).post('/api/auth/login').send({ email: 'not-an-email' });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    });
    it('requires a token for protected routes and rejects garbage tokens', async () => {
      expect((await request(app).get('/api/dashboard/overview')).status).toBe(401);
      expect((await request(app).get('/api/dashboard/overview').set(as('garbage'))).status).toBe(401);
    });
    it('GET /api/auth/me returns the current user', async () => {
      const r = await request(app).get('/api/auth/me').set(as(viewer));
      expect(r.body.user.role).toBe('viewer');
    });
    it('only admins can manage users', async () => {
      expect((await request(app).get('/api/users').set(as(facility))).status).toBe(403);
      const ok = await request(app).get('/api/users').set(as(admin));
      expect(ok.status).toBe(200);
      expect(ok.body.users.length).toBe(4);
      const created = await request(app).post('/api/users').set(as(admin)).send({ name: 'New', email: 'new@t.local', password: 'longenough1', role: 'viewer' });
      expect(created.status).toBe(201);
      expect((await request(app).post('/api/users').set(as(admin)).send({ name: 'Dup', email: 'new@t.local', password: 'longenough1', role: 'viewer' })).status).toBe(409);
    });
    it('does not let an admin disable their own account', async () => {
      const me = (await request(app).get('/api/auth/me').set(as(admin))).body.user;
      const r = await request(app).patch(`/api/users/${me.id}`).set(as(admin)).send({ isActive: false });
      expect(r.status).toBe(400);
    });
    it('has an unauthenticated health endpoint reporting the DB state', async () => {
      const r = await request(app).get('/api/health');
      expect(r.status).toBe(200);
      expect(r.body.database).toBe('connected');
      expect(r.body.mlService).toBe('down'); // nothing listens on the test ML port
    });
    it('returns JSON 404s and rejects malformed JSON', async () => {
      const r = await request(app).get('/api/does-not-exist').set(as(admin));
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
      const bad = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad');
      expect(bad.status).toBe(400);
    });
    it('treats a foreign CORS origin as a normal request, never a 500 (regression)', async () => {
      const r = await request(app).get('/api/health').set('Origin', 'http://evil.example');
      expect(r.status).toBe(200);
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
      const ok = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');
      expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    });
  });

  describe('sensor ingestion', () => {
    const KEY = { 'x-api-key': process.env.SIMULATOR_INGEST_API_KEY ?? 'dev_simulator_key' };
    it('rejects requests without credentials, and viewers', async () => {
      expect((await request(app).post('/api/sensors/ingest').send({ sensorId: 'TENG-HVAC-01', value: 1 })).status).toBe(401);
      expect((await request(app).post('/api/sensors/ingest').set(as(viewer)).send({ sensorId: 'TENG-HVAC-01', value: 1 })).status).toBe(403);
      expect((await request(app).post('/api/sensors/ingest').set('x-api-key', 'wrong').send({ sensorId: 'TENG-HVAC-01', value: 1 })).status).toBe(401);
    });
    it('accepts a batch with the device key and stores readings', async () => {
      const r = await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'TENG-ENERGY-01', value: 48.2 }, { sensorId: 'TENG-HVAC-01', value: 22, isOn: true }, { sensorId: 'TENG-OCC-01', value: 33, occupancyCount: 33 }] });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ accepted: 3, rejected: [] });
      const { SensorReading } = await import('../src/models');
      expect(await SensorReading.countDocuments({ sensor: ids['TENG-ENERGY-01'] })).toBe(1);
    });
    it('accepts a single reading object and a staff JWT', async () => {
      const r = await request(app).post('/api/sensors/ingest').set(as(facility)).send({ sensorId: 'TENG-LIGHT-01', value: 4.5 });
      expect(r.status).toBe(201);
      expect(r.body.accepted).toBe(1);
    });
    it('reports per-reading rejections (unknown sensor, future time) with 207', async () => {
      const future = new Date(Date.now() + 3600_000).toISOString();
      const r = await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'TENG-SOLAR-01', value: 5 }, { sensorId: 'NOPE-1', value: 1 }, { sensorId: 'TENG-SOLAR-01', value: 5, timestamp: future }] });
      expect(r.status).toBe(207);
      expect(r.body.accepted).toBe(1);
      expect(r.body.rejected.map((x: { reason: string }) => x.reason)).toEqual(['Unknown sensorId', 'Timestamp is in the future']);
    });
    it('returns 422 when nothing in the batch is valid', async () => {
      const r = await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'NOPE', value: 1 }] });
      expect(r.status).toBe(422);
    });
    it('returns field-level validation errors for a malformed reading', async () => {
      const r = await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'TENG-HVAC-01', value: 'abc' }] });
      expect(r.status).toBe(400);
      expect(r.body.error.details[0].path).toBe('readings.0.value');
    });
    it('updates the live state used by the dashboard', async () => {
      await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'TENG-ENERGY-01', value: 51.5 }] });
      const r = await request(app).get('/api/energy/current').set(as(viewer));
      const b = r.body.buildings.find((x: { code: string }) => x.code === 'TENG');
      expect(b.powerKw).toBe(51.5);
      expect(b.hvacKw).toBe(22);
      expect(b.isStale).toBe(false);
    });
  });

  describe('sensors & buildings management', () => {
    it('lists sensors with latest values and filters by building', async () => {
      const r = await request(app).get(`/api/sensors?buildingId=${buildingId}`).set(as(viewer));
      expect(r.body.count).toBe(5);
      expect(r.body.sensors.find((s: { sensorId: string }) => s.sensorId === 'TENG-HVAC-01').latest.value).toBe(22);
    });
    it('lets facility managers create sensors, which can then ingest; viewers cannot', async () => {
      const body = { sensorId: 'TENG-TEMP-01', buildingId, category: 'temperature', unit: '°C' };
      expect((await request(app).post('/api/sensors').set(as(viewer)).send(body)).status).toBe(403);
      expect((await request(app).post('/api/sensors').set(as(facility)).send(body)).status).toBe(201);
      expect((await request(app).post('/api/sensors').set(as(facility)).send(body)).status).toBe(409);
      expect((await request(app).post('/api/sensors').set(as(facility)).send({ ...body, sensorId: 'X-1', buildingId: new Types.ObjectId().toString() })).status).toBe(400);
      const ing = await request(app).post('/api/sensors/ingest').set(as(facility)).send({ sensorId: 'TENG-TEMP-01', value: 27.5 });
      expect(ing.body.accepted).toBe(1);
    });
    it('ignores readings from deactivated sensors', async () => {
      const sensorId = (await request(app).get('/api/sensors?category=temperature').set(as(admin))).body.sensors[0].id;
      await request(app).patch(`/api/sensors/${sensorId}`).set(as(admin)).send({ isActive: false });
      const r = await request(app).post('/api/sensors/ingest').set(as(admin)).send({ sensorId: 'TENG-TEMP-01', value: 1 });
      expect(r.status).toBe(422);
    });
    it('returns building detail with analytics, rooms and sensors; 404/400 for bad ids', async () => {
      const r = await request(app).get(`/api/buildings/${buildingId}`).set(as(viewer));
      expect(r.status).toBe(200);
      expect(r.body.rooms).toHaveLength(1);
      expect(r.body.analytics.code).toBe('TENG');
      expect(r.body.hourly.length).toBeGreaterThan(10);
      expect((await request(app).get(`/api/buildings/${new Types.ObjectId()}`).set(as(viewer))).status).toBe(404);
      expect((await request(app).get('/api/buildings/xyz').set(as(viewer))).status).toBe(400);
    });
    it('returns raw readings for a building', async () => {
      const r = await request(app).get(`/api/buildings/${buildingId}/readings?category=hvac&minutes=30`).set(as(viewer));
      expect(r.body.count).toBeGreaterThan(0);
      expect(r.body.readings[0]).toMatchObject({ sensorId: 'TENG-HVAC-01', category: 'hvac' });
    });
    it('creates, updates and (admin only) deletes a building; refuses to delete one with sensors', async () => {
      const body = { name: 'Gym', code: 'gym', type: 'academic', totalAreaSqm: 500, maxOccupancy: 50, position3D: { x: 1, y: 0, z: 1 } };
      expect((await request(app).post('/api/buildings').set(as(viewer)).send(body)).status).toBe(403);
      const c = await request(app).post('/api/buildings').set(as(facility)).send(body);
      expect(c.status).toBe(201);
      expect(c.body.building.code).toBe('GYM');
      const id = c.body.building._id;
      expect((await request(app).patch(`/api/buildings/${id}`).set(as(facility)).send({ floors: 2 })).body.building.floors).toBe(2);
      expect((await request(app).delete(`/api/buildings/${id}`).set(as(facility))).status).toBe(403);
      expect((await request(app).delete(`/api/buildings/${buildingId}`).set(as(admin))).status).toBe(409);
      expect((await request(app).delete(`/api/buildings/${id}`).set(as(admin))).status).toBe(200);
    });
    it('ranks buildings by waste / consumption / efficiency / cost', async () => {
      const waste = await request(app).get('/api/buildings/analytics?sort=waste').set(as(viewer));
      expect(waste.body.buildings[0].code).toBe('TENG'); // hostel has no HVAC/lighting waste when occupied
      expect(waste.body.buildings[0].wasteKwhPerDay).toBeGreaterThan(0);
      const cons = await request(app).get('/api/buildings/analytics?sort=consumption').set(as(viewer));
      expect(cons.body.buildings.map((b: { rank: number }) => b.rank)).toEqual([1, 2]);
      expect((await request(app).get('/api/buildings/analytics?sort=bogus').set(as(viewer))).status).toBe(400);
    });
  });

  describe('dashboard, energy & water', () => {
    it('serves all KPIs', async () => {
      const r = await request(app).get('/api/dashboard/overview').set(as(viewer));
      expect(r.status).toBe(200);
      const k = r.body.kpis;
      for (const key of ['currentPowerKw', 'todayEnergyKwh', 'todayCostInr', 'todayWaterLiters', 'solarGenerationKw', 'activeAnomalies', 'efficiencyScore']) expect(k).toHaveProperty(key);
      expect(k.efficiencyScore).toBeGreaterThan(0);
      expect(k.efficiencyScore).toBeLessThanOrEqual(100);
      expect(k.predictedNext24hKwh).toBeNull(); // no forecast stored yet
      expect(r.body.buildings).toHaveLength(2);
    });
    it('returns hourly and daily energy history', async () => {
      const h = await request(app).get('/api/energy/history?hours=48').set(as(viewer));
      expect(h.body.points.length).toBeGreaterThan(40);
      const d = await request(app).get('/api/energy/history?granularity=day&hours=120').set(as(viewer));
      expect(d.body.points.length).toBeGreaterThanOrEqual(5);
      expect(d.body.points[1]).toHaveProperty('peakDemandKw');
    });
    it('splits energy by category and building', async () => {
      const r = await request(app).get('/api/energy/breakdown?days=5').set(as(viewer));
      expect(r.body.categories.map((c: { name: string }) => c.name)).toEqual(['HVAC', 'Lighting', 'Other equipment']);
      expect(r.body.buildings).toHaveLength(2);
    });
    it('reports water usage and leak indicators', async () => {
      const r = await request(app).get('/api/water/leaks').set(as(viewer));
      expect(r.body.perBuilding).toHaveLength(1);
      expect(r.body.perBuilding[0].litersPerDay).toBeCloseTo(14400, -2);
      const s = await request(app).get('/api/resources/summary?days=5').set(as(viewer));
      expect(s.body.water.liters).toBeGreaterThan(50000);
      expect(s.body.solar.kwh).toBeGreaterThan(0);
    });
    it('validates query parameters', async () => {
      expect((await request(app).get('/api/energy/history?granularity=year').set(as(viewer))).status).toBe(400);
    });
  });

  describe('anomaly detection -> alerts -> recommendations', () => {
    let anomalyId = '';
    it('detects an injected fault from live data (HVAC running while the building is empty)', async () => {
      const KEY = { 'x-api-key': process.env.SIMULATOR_INGEST_API_KEY ?? 'dev_simulator_key' };
      await request(app).post('/api/sensors/ingest').set(KEY).send({ readings: [{ sensorId: 'TENG-OCC-01', value: 0 }, { sensorId: 'TENG-HVAC-01', value: 30 }, { sensorId: 'TENG-ENERGY-01', value: 70 }] });
      const { runDetectionCycle, clearBaselineCache } = await import('../src/services/anomalyService');
      clearBaselineCache();
      // evaluate at an hour where the fixture's baseline says "empty, HVAC ~2 kW": 20:00 UTC on a weekday
      const noon = new Date(Date.now());
      noon.setUTCHours(20, 5, 0, 0);
      const found = await runDetectionCycle(noon);
      const hv = found.find((f) => f.type === 'hvac_waste');
      expect(hv).toBeDefined();
      expect(hv!.observed).toBe(30);
      const list = await request(app).get('/api/anomalies?status=unresolved').set(as(viewer));
      expect(list.body.total).toBeGreaterThanOrEqual(1);
      const a = list.body.anomalies.find((x: { type: string }) => x.type === 'hvac_waste');
      expect(a).toMatchObject({ severity: expect.any(String), status: 'open', detectionMethod: 'rule_based' });
      expect(a.building.name).toBe('Test Engineering');
      anomalyId = a._id;
    });
    it('raises an alert, a recommendation and a building status change for it', async () => {
      const al = await request(app).get('/api/alerts').set(as(viewer));
      expect(al.body.unread).toBeGreaterThanOrEqual(1);
      expect(al.body.alerts[0].message).toContain('Test Engineering');
      const recs = await request(app).get('/api/recommendations').set(as(viewer));
      expect(recs.body.recommendations.some((r: { sourceAnomaly?: string }) => r.sourceAnomaly === anomalyId)).toBe(true);
      const b = await request(app).get('/api/buildings/analytics').set(as(viewer));
      expect(b.body.buildings.find((x: { code: string }) => x.code === 'TENG').status).not.toBe('normal');
    });
    it('does not duplicate the same ongoing anomaly', async () => {
      const { runDetectionCycle } = await import('../src/services/anomalyService');
      const t = new Date(); t.setUTCHours(20, 10, 0, 0);
      await runDetectionCycle(t);
      const list = await request(app).get('/api/anomalies?type=hvac_waste&buildingId=' + buildingId).set(as(viewer));
      expect(list.body.total).toBe(1);
    });
    it('filters anomalies by severity/type/building and validates filters', async () => {
      expect((await request(app).get('/api/anomalies?severity=low&type=water_leak_suspected').set(as(viewer))).body.total).toBe(0);
      expect((await request(app).get('/api/anomalies?severity=extreme').set(as(viewer))).status).toBe(400);
      const sum = await request(app).get('/api/anomalies/summary').set(as(viewer));
      expect(sum.body.byType.hvac_waste).toBeGreaterThanOrEqual(1);
    });
    it('lets staff change status (viewers cannot) and tracks who resolved it', async () => {
      expect((await request(app).patch(`/api/anomalies/${anomalyId}`).set(as(viewer)).send({ status: 'resolved' })).status).toBe(403);
      expect((await request(app).patch(`/api/anomalies/${anomalyId}`).set(as(facility)).send({ status: 'bogus' })).status).toBe(400);
      const inv = await request(app).patch(`/api/anomalies/${anomalyId}`).set(as(facility)).send({ status: 'investigating' });
      expect(inv.body.anomaly.status).toBe('investigating');
      const res = await request(app).patch(`/api/anomalies/${anomalyId}`).set(as(facility)).send({ status: 'resolved' });
      expect(res.body.anomaly.status).toBe('resolved');
      expect(res.body.anomaly.resolvedAt).toBeTruthy();
      expect(res.body.anomaly.resolvedBy).toBeTruthy();
    });
    it('does not re-raise an anomaly an operator chose to ignore', async () => {
      const { Anomaly } = await import('../src/models');
      await Anomaly.updateMany({}, { $set: { status: 'ignored' } });
      const { runDetectionCycle } = await import('../src/services/anomalyService');
      const t = new Date(); t.setUTCHours(20, 20, 0, 0);
      await runDetectionCycle(t);
      expect(await Anomaly.countDocuments({ status: 'open', type: 'hvac_waste' })).toBe(0);
    });
    it('manages recommendation status', async () => {
      const recs = await request(app).get('/api/recommendations').set(as(viewer));
      const id = recs.body.recommendations[0]._id;
      expect((await request(app).patch(`/api/recommendations/${id}`).set(as(viewer)).send({ status: 'accepted' })).status).toBe(403);
      const r = await request(app).patch(`/api/recommendations/${id}`).set(as(facility)).send({ status: 'accepted' });
      expect(r.body.recommendation.status).toBe('accepted');
    });
    it('marks alerts as read', async () => {
      const al = await request(app).get('/api/alerts?unread=true').set(as(viewer));
      const first = al.body.alerts[0]._id;
      await request(app).patch(`/api/alerts/${first}/read`).set(as(viewer));
      const after = await request(app).get('/api/alerts').set(as(viewer));
      expect(after.body.unread).toBe(al.body.unread - 1);
      await request(app).post('/api/alerts/read-all').set(as(viewer));
      expect((await request(app).get('/api/alerts').set(as(viewer))).body.unread).toBe(0);
    });
  });

  describe('ML-dependent endpoints degrade gracefully when the ML service is down', () => {
    it('returns 503 with a helpful message', async () => {
      const f = await request(app).get('/api/predictions/forecast?resource=electricity&horizon=24h').set(as(viewer));
      expect(f.status).toBe(503);
      expect(f.body.error.message).toContain('ML service is not reachable');
      expect((await request(app).post('/api/recommendations/generate').set(as(facility))).status).toBe(503);
    });
    it('still serves stored predictions (empty) and enforces roles', async () => {
      const r = await request(app).get('/api/predictions?resource=electricity&horizon=24h').set(as(viewer));
      expect(r.status).toBe(200);
      expect(r.body.forecast).toBeNull();
      expect((await request(app).post('/api/predictions/generate').set(as(viewer)).send({})).status).toBe(403);
      expect((await request(app).post('/api/predictions/train').set(as(facility))).status).toBe(403);
    });
    it('reports a down simulator as 503 on the control proxy', async () => {
      expect((await request(app).get('/api/simulator/status').set(as(viewer))).status).toBe(503);
      expect((await request(app).post('/api/simulator/demo/start').set(as(viewer)).send({})).status).toBe(403);
    });
  });

  describe('what-if simulation', () => {
    const run = (token: string, body: object) => request(app).post('/api/simulations').set(as(token)).send(body);
    it('a scenario with no changes saves exactly nothing', async () => {
      const r = await run(facility, { save: false });
      expect(r.status).toBe(201);
      expect(r.body.result.energySavedKwhPerDay).toBe(0);
      expect(r.body.result.costSavedInrPerMonth).toBe(0);
    });
    it('HVAC reduction saves energy, cost and CO2 consistently', async () => {
      const r = (await run(facility, { hvacReductionPct: 10, save: false })).body.result;
      expect(r.energySavedKwhPerDay).toBeGreaterThan(0);
      expect(r.afterEnergyKwhPerDay).toBeCloseTo(r.beforeEnergyKwhPerDay - r.energySavedKwhPerDay, 1);
      expect(r.costSavedInrPerMonth).toBeCloseTo(r.energySavedKwhPerDay * 8 * 30, 0);
      expect(r.co2ReductionKgPerMonth).toBeCloseTo(r.energySavedKwhPerDay * 30 * 0.82, 0);
      // HVAC is ~half of the engineering block's energy in the fixture: 10% of HVAC must be well under 10% overall
      expect(r.energySavedPct).toBeGreaterThan(0);
      expect(r.energySavedPct).toBeLessThan(10);
    });
    it('larger reductions save more; targeting one building saves less than the campus', async () => {
      const a = (await run(facility, { hvacReductionPct: 10, save: false })).body.result.energySavedKwhPerDay;
      const b = (await run(facility, { hvacReductionPct: 20, save: false })).body.result.energySavedKwhPerDay;
      const c = (await run(facility, { hvacReductionPct: 20, targetBuildings: [hostelId], save: false })).body.result.energySavedKwhPerDay;
      expect(b).toBeCloseTo(a * 2, 1);
      expect(c).toBe(0); // the hostel has no HVAC
    });
    it('more solar lowers grid energy; more occupancy raises it; hostel reduction only touches the hostel', async () => {
      expect((await run(facility, { solarCapacityIncreasePct: 100, save: false })).body.result.energySavedKwhPerDay).toBeGreaterThan(0);
      expect((await run(facility, { occupancyChangePct: 20, save: false })).body.result.energySavedKwhPerDay).toBeLessThan(0);
      const h = (await run(facility, { hostelConsumptionReductionPct: 20, save: false })).body.result;
      expect(h.breakdown.find((b: { code: string }) => b.code === 'TENG').afterKwh).toBe(h.breakdown.find((b: { code: string }) => b.code === 'TENG').beforeKwh);
      expect(h.energySavedKwhPerDay).toBeGreaterThan(0);
    });
    it('models water savings and closing earlier', async () => {
      expect((await run(facility, { waterConsumptionReductionPct: 25, save: false })).body.result.waterSavedLitersPerDay).toBeCloseTo(0.25 * 14400, -1);
      expect((await run(facility, { operatingHoursShiftMin: 60, save: false })).body.result.energySavedKwhPerDay).toBeGreaterThan(0);
    });
    it('validates input, enforces roles and stores saved runs', async () => {
      expect((await run(facility, { hvacReductionPct: 150 })).status).toBe(400);
      expect((await run(viewer, { hvacReductionPct: 10 })).status).toBe(403);
      const saved = await run(facility, { hvacReductionPct: 15, label: 'My scenario' });
      expect(saved.body.id).toBeTruthy();
      const list = await request(app).get('/api/simulations').set(as(facility));
      expect(list.body.simulations[0].label).toBe('My scenario');
      expect(list.body.simulations[0].result.energySavedKwhPerDay).toBeGreaterThan(0);
    });
  });

  describe('settings & reports', () => {
    it('reads and updates alert thresholds (staff only, validated)', async () => {
      const g = await request(app).get('/api/settings/thresholds').set(as(viewer));
      expect(g.body.thresholds.highEnergyDeviationPct).toBe(35);
      expect((await request(app).put('/api/settings/thresholds').set(as(viewer)).send({ lowOccupancyPct: 12 })).status).toBe(403);
      expect((await request(app).put('/api/settings/thresholds').set(as(facility)).send({ lowOccupancyPct: 999 })).status).toBe(400);
      const u = await request(app).put('/api/settings/thresholds').set(as(facility)).send({ lowOccupancyPct: 12 });
      expect(u.body.thresholds).toMatchObject({ lowOccupancyPct: 12, highEnergyDeviationPct: 35 });
      expect((await request(app).get('/api/settings/thresholds').set(as(viewer))).body.thresholds.lowOccupancyPct).toBe(12);
    });
    it('generates a JSON campus report with every required section', async () => {
      const r = await request(app).get('/api/reports/campus?days=5').set(as(viewer));
      expect(r.status).toBe(200);
      for (const k of ['period', 'totals', 'anomalies', 'waste', 'recommendations', 'buildings', 'daily']) expect(r.body).toHaveProperty(k);
      expect(r.body.totals.energyKwh).toBeGreaterThan(1000);
      expect(r.body.totals.solarContributionPct).toBeGreaterThan(0);
      expect(r.body.buildings).toHaveLength(2);
    });
    it('exports the report as CSV and validates the date range', async () => {
      const r = await request(app).get('/api/reports/campus?days=5&format=csv').set(as(viewer));
      expect(r.headers['content-type']).toContain('text/csv');
      expect(r.headers['content-disposition']).toContain('attachment');
      expect(r.text).toContain('Building,Code,Energy kWh');
      expect(r.text).toContain('Test Engineering');
      const bad = await request(app).get('/api/reports/campus?from=2026-02-02&to=2026-01-01').set(as(viewer));
      expect(bad.status).toBe(400);
    });
  });

  describe('rollups (raw readings -> hourly consumption)', () => {
    it('aggregates raw readings of an hour into EnergyConsumption using primary sensors only', async () => {
      const { SensorReading, EnergyConsumption } = await import('../src/models');
      const { rollupHour } = await import('../src/services/rollupService');
      const hourStart = new Date(Date.UTC(2026, 0, 5, 10)); // an hour with no fixture rollup
      const t = (min: number) => new Date(hourStart.getTime() + min * 60_000);
      const docs = [];
      for (let m = 0; m < 60; m += 15) {
        docs.push(
          { sensor: ids['TENG-ENERGY-01'], building: buildingId, timestamp: t(m), value: 40 },
          { sensor: ids['TENG-HVAC-01'], building: buildingId, timestamp: t(m), value: 20 },
          { sensor: ids['TENG-LIGHT-01'], building: buildingId, timestamp: t(m), value: 5 },
          { sensor: ids['TENG-SOLAR-01'], building: buildingId, timestamp: t(m), value: 4 },
          { sensor: ids['TENG-OCC-01'], building: buildingId, timestamp: t(m), value: 30 }
        );
      }
      await SensorReading.collection.insertMany(docs.map((d) => ({ ...d, sensor: new Types.ObjectId(d.sensor), building: new Types.ObjectId(d.building) })));
      const res = await rollupHour(hourStart);
      expect(res.energy).toBe(1);
      const row = await EnergyConsumption.findOne({ building: buildingId, hourStart }).lean();
      expect(row).toMatchObject({ totalKwh: 40, avgPowerKw: 40, hvacKwh: 20, lightingKwh: 5, solarGeneratedKwh: 4, gridDrawKwh: 36, avgOccupancy: 30 });
      expect(row!.costInr).toBeCloseTo(36 * 8, 1);
      await rollupHour(hourStart); // idempotent
      expect(await EnergyConsumption.countDocuments({ building: buildingId, hourStart })).toBe(1);
    });
    it('keeps raw readings under a 7-day TTL index', async () => {
      const { SensorReading } = await import('../src/models');
      const idx = (await SensorReading.collection.indexes()).find((i) => i.key && (i.key as Record<string, number>).timestamp === 1 && i.expireAfterSeconds !== undefined);
      expect(idx?.expireAfterSeconds).toBe(7 * 24 * 3600);
    });
  });
});
