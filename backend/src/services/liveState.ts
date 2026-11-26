import { Types } from 'mongoose';
import { env } from '../config/env';
import { Building, Sensor, SensorReading } from '../models';
import { SensorCategory } from '../models/Sensor';

export interface SensorMeta {
  id: string;
  sensorId: string;
  buildingId: string;
  buildingCode: string;
  roomId?: string;
  category: SensorCategory;
  unit: string;
  metadata: Record<string, unknown>;
  isActive: boolean;
  /** Primary sensors measure the whole building (no room); sub-meters are excluded from totals. */
  isPrimary: boolean;
}

export interface BuildingLive {
  buildingId: string;
  code: string;
  name: string;
  type: string;
  updatedAt: string | null;
  isStale: boolean;
  powerKw: number;
  hvacKw: number;
  lightingKw: number;
  solarKw: number;
  waterLpm: number;
  tankLevelPct: number | null;
  occupancy: number;
  occupancyTotal: number;
  temperature: number | null;
  humidity: number | null;
  co2: number | null;
  hvacOn: boolean;
  lightsOn: boolean;
  hasHVAC: boolean;
  hasSolar: boolean;
  hasWater: boolean;
}

interface Latest {
  value: number;
  ts: Date;
  isOn?: boolean;
}

interface BuildingInfo {
  id: string;
  code: string;
  name: string;
  type: string;
  hasHVAC: boolean;
  hasSolar: boolean;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const avg = (a: number[]) => (a.length ? sum(a) / a.length : 0);

class LiveStateStore {
  private sensorsByKey = new Map<string, SensorMeta>(); // human sensorId -> meta
  private sensorsById = new Map<string, SensorMeta>(); // ObjectId string -> meta
  private latest = new Map<string, Latest>(); // ObjectId string -> latest reading
  private buildings = new Map<string, BuildingInfo>();
  private loaded = false;

  /** (Re)loads sensor + building metadata and the latest reading of every sensor. */
  async load(): Promise<void> {
    const [buildings, sensors] = await Promise.all([Building.find().lean(), Sensor.find().lean()]);
    this.buildings.clear();
    for (const b of buildings) {
      this.buildings.set(String(b._id), {
        id: String(b._id),
        code: b.code,
        name: b.name,
        type: b.type,
        hasHVAC: b.hasHVAC,
        hasSolar: b.hasSolar,
      });
    }
    this.sensorsByKey.clear();
    this.sensorsById.clear();
    for (const s of sensors) {
      const code = this.buildings.get(String(s.building))?.code ?? '';
      const meta: SensorMeta = {
        id: String(s._id),
        sensorId: s.sensorId,
        buildingId: String(s.building),
        buildingCode: code,
        roomId: s.room ? String(s.room) : undefined,
        category: s.category,
        unit: s.unit,
        metadata: (s.metadata ?? {}) as Record<string, unknown>,
        isActive: s.isActive,
        isPrimary: !s.room,
      };
      this.sensorsByKey.set(s.sensorId, meta);
      this.sensorsById.set(meta.id, meta);
    }
    // Seed "latest" from the database so the dashboard is populated before any live data arrives.
    this.latest.clear();
    await Promise.all(
      sensors.map(async (s) => {
        const r = await SensorReading.findOne({ sensor: s._id }).sort({ timestamp: -1 }).lean();
        if (r) this.latest.set(String(s._id), { value: r.value, ts: r.timestamp, isOn: r.isOn });
      })
    );
    this.loaded = true;
  }

  get isLoaded() {
    return this.loaded;
  }

  sensorByKey(sensorId: string): SensorMeta | undefined {
    return this.sensorsByKey.get(sensorId);
  }

  sensorById(id: string): SensorMeta | undefined {
    return this.sensorsById.get(id);
  }

  allSensors(): SensorMeta[] {
    return [...this.sensorsById.values()];
  }

  buildingInfo(id: string): BuildingInfo | undefined {
    return this.buildings.get(id);
  }

  buildingByCode(code: string): BuildingInfo | undefined {
    return [...this.buildings.values()].find((b) => b.code === code);
  }

  latestOf(sensorObjectId: string): { value: number; timestamp: string; isOn?: boolean } | null {
    const l = this.latest.get(sensorObjectId);
    return l ? { value: l.value, timestamp: l.ts.toISOString(), isOn: l.isOn } : null;
  }

  apply(meta: SensorMeta, value: number, ts: Date, isOn?: boolean): void {
    const cur = this.latest.get(meta.id);
    if (!cur || ts >= cur.ts) this.latest.set(meta.id, { value, ts, isOn });
  }

  snapshot(buildingId: string): BuildingLive | null {
    const info = this.buildings.get(buildingId);
    if (!info) return null;
    const sensors = [...this.sensorsById.values()].filter((s) => s.buildingId === buildingId && s.isActive);
    const vals = (cat: SensorCategory, primaryOnly = false) =>
      sensors
        .filter((s) => s.category === cat && (!primaryOnly || s.isPrimary))
        .map((s) => ({ s, l: this.latest.get(s.id) }))
        .filter((x): x is { s: SensorMeta; l: Latest } => !!x.l);

    const power = vals('energy_meter', true);
    const hvac = vals('hvac', true);
    const light = vals('lighting', true);
    const solar = vals('solar_inverter');
    const water = vals('water_flow');
    const tank = vals('water_tank_level');
    const occ = vals('occupancy');
    const temp = vals('temperature');
    const hum = vals('humidity');
    const co2 = vals('co2');

    const all = [power, hvac, light, solar, water, tank, occ, temp, hum, co2].flat();
    const newest = all.reduce<Date | null>((m, x) => (!m || x.l.ts > m ? x.l.ts : m), null);
    const isStale = !newest || Date.now() - newest.getTime() > env.liveStaleSeconds * 1000;

    const hvacKw = sum(hvac.map((x) => x.l.value));
    const lightingKw = sum(light.map((x) => x.l.value));
    return {
      buildingId,
      code: info.code,
      name: info.name,
      type: info.type,
      updatedAt: newest ? newest.toISOString() : null,
      isStale,
      powerKw: sum(power.map((x) => x.l.value)),
      hvacKw,
      lightingKw,
      solarKw: sum(solar.map((x) => x.l.value)),
      waterLpm: sum(water.map((x) => x.l.value)),
      tankLevelPct: tank.length ? tank[0].l.value : null,
      occupancy: avg(occ.map((x) => x.l.value)),
      occupancyTotal: sum(occ.map((x) => x.l.value)),
      temperature: temp.length ? avg(temp.map((x) => x.l.value)) : null,
      humidity: hum.length ? avg(hum.map((x) => x.l.value)) : null,
      co2: co2.length ? avg(co2.map((x) => x.l.value)) : null,
      hvacOn: hvac.length ? hvac.some((x) => (x.l.isOn ?? x.l.value > 0.1)) && hvacKw > 0.1 : false,
      lightsOn: light.length ? light.some((x) => (x.l.isOn ?? x.l.value > 0.2)) : false,
      hasHVAC: info.hasHVAC,
      hasSolar: info.hasSolar,
      hasWater: water.length > 0,
    };
  }

  all(): BuildingLive[] {
    return [...this.buildings.keys()]
      .map((id) => this.snapshot(id))
      .filter((x): x is BuildingLive => !!x);
  }

  campus() {
    const b = this.all();
    const powerKw = sum(b.map((x) => x.powerKw));
    const solarKw = sum(b.map((x) => x.solarKw));
    return {
      powerKw,
      hvacKw: sum(b.map((x) => x.hvacKw)),
      lightingKw: sum(b.map((x) => x.lightingKw)),
      solarKw,
      gridKw: Math.max(powerKw - solarKw, 0),
      waterLpm: sum(b.map((x) => x.waterLpm)),
      occupancyTotal: sum(b.map((x) => x.occupancyTotal)),
      solarCoveragePct: powerKw > 0 ? Math.min(100, (solarKw / powerKw) * 100) : 0,
      isStale: b.length ? b.every((x) => x.isStale) : true,
      updatedAt: b.reduce<string | null>((m, x) => (x.updatedAt && (!m || x.updatedAt > m) ? x.updatedAt : m), null),
    };
  }

  /** Latest value of a building's primary sensor of a category (used to link anomalies to a sensor). */
  primarySensor(buildingId: string, category: SensorCategory): SensorMeta | undefined {
    const list = [...this.sensorsById.values()].filter((s) => s.buildingId === buildingId && s.category === category);
    return list.find((s) => s.isPrimary) ?? list[0];
  }

  registerSensor(doc: { _id: Types.ObjectId; sensorId: string; building: Types.ObjectId; room?: Types.ObjectId; category: SensorCategory; unit: string; metadata?: unknown; isActive: boolean }) {
    const meta: SensorMeta = {
      id: String(doc._id),
      sensorId: doc.sensorId,
      buildingId: String(doc.building),
      buildingCode: this.buildings.get(String(doc.building))?.code ?? '',
      roomId: doc.room ? String(doc.room) : undefined,
      category: doc.category,
      unit: doc.unit,
      metadata: (doc.metadata ?? {}) as Record<string, unknown>,
      isActive: doc.isActive,
      isPrimary: !doc.room,
    };
    this.sensorsByKey.set(meta.sensorId, meta);
    this.sensorsById.set(meta.id, meta);
  }
}

export const liveState = new LiveStateStore();
