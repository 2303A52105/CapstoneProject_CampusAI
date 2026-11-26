import { BuildingBlueprint, SensorBlueprint, CAMPUS } from '../data/campusDefinition';
import { occupancyFraction, activityFraction } from '../lib/occupancy';
import { outdoorTemperature, outdoorHumidity, solarIrradianceFraction } from '../lib/climate';
import {
  hvacPowerKw,
  lightingPowerKw,
  equipmentPowerKw,
  totalBuildingPowerKw,
  solarGenerationKw,
  waterFlowLpm,
  nextTankLevelPct,
} from '../lib/energyModel';
import { mulberry32, hashStringToSeed, boundedNoise, clamp } from '../lib/prng';
import { findActiveAnomalies, AnomalyEvent } from '../lib/anomalies';
import { campusClock, CampusClock } from '../lib/campusTime';

export const INTERVAL_MINUTES = 15;
export const SEED_DAYS = 7;

/** In-memory representation of one generated reading, before DB IDs are attached. */
export interface RawReadingRecord {
  buildingCode: string;
  sensorSuffix: string;
  category: SensorBlueprint['category'];
  timestamp: Date;
  value: number;
  voltage?: number;
  current?: number;
  powerFactor?: number;
  occupancyCount?: number;
  setpointTemp?: number;
  isOn?: boolean;
  isAnomalousSample?: boolean; // internal bookkeeping only, never written to DB
}

function isOperatingHour(building: BuildingBlueprint, hourDecimal: number): boolean {
  const [startH, startM] = building.operatingHours.start.split(':').map(Number);
  const [endH, endM] = building.operatingHours.end.split(':').map(Number);
  const startDec = startH + startM / 60;
  const endDec = endH + endM / 60;
  if (endDec <= startDec) return true; // e.g. hostel 00:00-23:59
  return hourDecimal >= startDec && hourDecimal < endDec;
}

export type AnomalyProvider = (
  buildingCode: string,
  category: string,
  dayIndex: number,
  hourDecimal: number
) => AnomalyEvent[];

export interface TickOptions {
  timestamp: Date;
  /** Used for per-day weather variation and (for the seed) static anomaly lookup. */
  dayIndex: number;
  /** Deterministic per-tick noise key. */
  noiseKey: string | number;
  /** Mutable per-building water-tank state carried across ticks. */
  tankState: Map<string, number>;
  /** Minutes represented by one tick (drives tank drain). */
  intervalMinutes: number;
  getAnomalies: AnomalyProvider;
  /** Override the campus clock (used by the demo "time-lapse" mode). */
  clock?: CampusClock;
}

/**
 * Computes one reading per sensor for a single instant. Shared by the Phase 2
 * seed (historical) and the Phase 4 live simulator, so both produce data from
 * exactly the same causal model.
 */
export function generateTick(opts: TickOptions): RawReadingRecord[] {
  const { timestamp, dayIndex, noiseKey, tankState: tankLevelState, intervalMinutes, getAnomalies } = opts;
  const records: RawReadingRecord[] = [];
  const clock = opts.clock ?? campusClock(timestamp);
  const hour = clock.hour;
  const minute = clock.minute;
  const hourDecimal = hour + minute / 60;
  const dayOfWeek = clock.dayOfWeek;
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

  {
    // Campus-wide weather offset for the day (same for every building, changes daily)
    const dayWeatherOffset = boundedNoise(mulberry32(hashStringToSeed(`weather-${dayIndex}`)), 2.5);
    const cloudRand = mulberry32(hashStringToSeed(`cloud-${dayIndex}`));
    const cloudFactor = clamp(0.75 + boundedNoise(cloudRand, 0.25), 0.4, 1.0);

    const outdoorTempC = outdoorTemperature(hourDecimal, dayWeatherOffset);
    const outdoorHum = outdoorHumidity(hourDecimal, dayWeatherOffset);
    const irradiance = solarIrradianceFraction(hourDecimal, cloudFactor);

    for (const building of CAMPUS) {
      const occFrac = occupancyFraction(building.occupancyPattern, {
        hour,
        minute,
        isWeekend,
        dayIndex,
        dayOfWeek,
      });
      const demandFrac = activityFraction(building.occupancyPattern, { hour, minute, isWeekend, dayIndex, dayOfWeek });
      const operating = isOperatingHour(building, hourDecimal);

      const hvacKw = hvacPowerKw(building.energyProfile, demandFrac, outdoorTempC, operating);
      const lightingKw = lightingPowerKw(building.energyProfile, demandFrac, hourDecimal);
      const equipmentKw = equipmentPowerKw(building.energyProfile, demandFrac);
      let totalKw = totalBuildingPowerKw(building.energyProfile, hvacKw, lightingKw, equipmentKw);
      const solarKw = solarGenerationKw(building.energyProfile, irradiance);

      let waterLpm = 0;
      if (building.waterProfile) {
        waterLpm = waterFlowLpm(building.waterProfile, demandFrac);
      }

      for (const sensor of building.sensors) {
        const sensorSeed = mulberry32(hashStringToSeed(`${building.code}-${sensor.suffix}-${noiseKey}`));
        const activeAnomalies = getAnomalies(building.code, sensor.category, dayIndex, hourDecimal);
        const anomalyMultiplier = activeAnomalies.length
          ? activeAnomalies.reduce((acc, e) => acc * e.multiplier, 1)
          : 1;
        const isAnomalous = activeAnomalies.length > 0;

        const isSecondarySensor = Boolean(sensor.roomName) &&
          (sensor.category === 'energy_meter' || sensor.category === 'hvac' || sensor.category === 'lighting');

        switch (sensor.category) {
          case 'energy_meter': {
            const base = isSecondarySensor ? totalKw * 0.28 : totalKw;
            const noisy = Math.max(0, base * (1 + boundedNoise(sensorSeed, 0.04)));
            const value = noisy * (activeAnomalies.some((e) => e.affectedCategories.includes('energy_meter'))
              ? anomalyMultiplier
              : 1);
            const powerFactor = clamp(0.9 + boundedNoise(sensorSeed, 0.04), 0.82, 0.98);
            const voltage = 230 + boundedNoise(sensorSeed, 4);
            const current = (value * 1000) / (voltage * powerFactor);
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(2)),
              voltage: Number(voltage.toFixed(1)),
              current: Number(current.toFixed(2)),
              powerFactor: Number(powerFactor.toFixed(2)),
              isAnomalousSample: isAnomalous,
            });
            break;
          }
          case 'hvac': {
            const forcedAnomaly = activeAnomalies.find(
              (e) => e.affectedCategories.includes('hvac') && e.forceOn
            );
            let value: number;
            if (forcedAnomaly) {
              // HVAC left running despite the building being empty: the normal
              // calculation would legitimately return 0 here, so we synthesize
              // a near-full-load draw directly from rated capacity instead of
              // multiplying a zero baseline (which would just stay zero).
              const forcedBase =
                (isSecondarySensor
                  ? building.energyProfile.hvacRatedKw * 0.3
                  : building.energyProfile.hvacRatedKw) * 0.55;
              value = Math.max(0, forcedBase * (1 + boundedNoise(sensorSeed, 0.05)));
            } else {
              const base = isSecondarySensor ? hvacKw * 0.3 : hvacKw;
              const noisy = Math.max(0, base * (1 + boundedNoise(sensorSeed, 0.05)));
              const rated = isSecondarySensor
                ? building.energyProfile.hvacRatedKw * 0.3
                : building.energyProfile.hvacRatedKw;
              const raw = noisy * (activeAnomalies.some((e) => e.affectedCategories.includes('hvac'))
                ? anomalyMultiplier
                : 1);
              // A faulty/strained unit can run hot, but can't physically draw
              // much more than its rated capacity — cap at a small overload margin.
              value = Math.min(raw, rated * 1.1);
            }
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(2)),
              setpointTemp: 24,
              isOn: value > 0.05,
              isAnomalousSample: isAnomalous,
            });
            break;
          }
          case 'lighting': {
            const base = isSecondarySensor ? lightingKw * 0.3 : lightingKw;
            const value = Math.max(0, base * (1 + boundedNoise(sensorSeed, 0.05)));
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(2)),
              isOn: value > building.energyProfile.lightingRatedKw * 0.05,
            });
            break;
          }
          case 'temperature': {
            // Indoor temp tracks outdoor, cooled somewhat if HVAC is running
            const coolingEffect = building.hasHVAC ? clamp(hvacKw / (building.energyProfile.hvacRatedKw || 1), 0, 1) * 4 : 0;
            let value = outdoorTempC - coolingEffect + boundedNoise(sensorSeed, 0.6);
            if (activeAnomalies.some((e) => e.affectedCategories.includes('temperature'))) {
              // Fault: HVAC is drawing power but not actually cooling the room.
              // Add back most of the cooling effect as excess heat (additive,
              // not multiplicative — temperature isn't a quantity you scale
              // by a power-style multiplier without producing absurd values).
              value += coolingEffect * 0.85 + 3;
            }
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(1)),
              isAnomalousSample: isAnomalous,
            });
            break;
          }
          case 'humidity': {
            const dehumidify = building.hasHVAC ? clamp(hvacKw / (building.energyProfile.hvacRatedKw || 1), 0, 1) * 8 : 0;
            const value = clamp(outdoorHum - dehumidify + boundedNoise(sensorSeed, 2), 35, 95);
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(1)),
            });
            break;
          }
          case 'co2': {
            const value = clamp(430 + boundedNoise(sensorSeed, 25), 380, 900);
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(0)),
            });
            break;
          }
          case 'occupancy': {
            // Find this sensor's room to scale by its capacity for a believable headcount
            const room = building.rooms.find((r) => r.name === sensor.roomName);
            const capacity = room?.maxCapacity ?? Math.round(building.maxOccupancy * 0.15);
            const count = Math.max(0, Math.round(occFrac * capacity * (1 + boundedNoise(sensorSeed, 0.15))));
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: count,
              occupancyCount: count,
            });
            break;
          }
          case 'water_flow': {
            let value = Math.max(0, waterLpm * (1 + boundedNoise(sensorSeed, 0.08)));
            if (activeAnomalies.some((e) => e.affectedCategories.includes('water_flow'))) {
              value *= anomalyMultiplier;
            }
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(2)),
              isAnomalousSample: isAnomalous,
            });
            break;
          }
          case 'water_tank_level': {
            const capacity = building.waterProfile?.tankCapacityLiters ?? 10000;
            const litersDrained = waterLpm * intervalMinutes;
            const current = tankLevelState.get(building.code) ?? 85;
            const next = nextTankLevelPct(current, litersDrained, capacity);
            tankLevelState.set(building.code, next);
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(next.toFixed(1)),
            });
            break;
          }
          case 'solar_inverter': {
            const value = Math.max(0, solarKw * (1 + boundedNoise(sensorSeed, 0.05)));
            records.push({
              buildingCode: building.code,
              sensorSuffix: sensor.suffix,
              category: sensor.category,
              timestamp,
              value: Number(value.toFixed(2)),
            });
            break;
          }
        }
      }
    }
  }

  return records;
}

/**
 * Generates every raw reading for the whole campus across SEED_DAYS days,
 * ending at `endDate` (must be aligned to a UTC hour so rollup buckets are full).
 */
export function generateAllReadings(endDate: Date): RawReadingRecord[] {
  const totalTicks = (SEED_DAYS * 24 * 60) / INTERVAL_MINUTES;
  const startDate = new Date(endDate.getTime() - totalTicks * INTERVAL_MINUTES * 60 * 1000);
  const tankState = new Map<string, number>();
  for (const building of CAMPUS) {
    if (building.waterProfile?.tankCapacityLiters) tankState.set(building.code, 85);
  }
  const records: RawReadingRecord[] = [];
  for (let tick = 0; tick < totalTicks; tick++) {
    const timestamp = new Date(startDate.getTime() + tick * INTERVAL_MINUTES * 60 * 1000);
    const dayIndex = Math.floor((timestamp.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000));
    records.push(
      ...generateTick({
        timestamp,
        dayIndex,
        noiseKey: tick,
        tankState,
        intervalMinutes: INTERVAL_MINUTES,
        getAnomalies: findActiveAnomalies,
      })
    );
  }
  return records;
}
