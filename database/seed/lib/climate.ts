import { clamp } from './prng';

/**
 * Ambient outdoor conditions the campus sits in (modelled loosely on a
 * Chennai-like humid subtropical climate, since HVAC/solar behaviour differs
 * a lot between climates). All building-level HVAC/lighting/solar
 * calculations derive from this shared curve so buildings stay internally
 * consistent with each other and with the weather.
 */

/** Outdoor temperature in °C for a given hour-of-day (0-23), with a small
 * day-to-day "weather" offset so not every day is identical. */
export function outdoorTemperature(hour: number, dayWeatherOffset: number): number {
  // Daily cycle: minimum ~24.5°C at 05:00, peak ~34.5°C at 14:00
  const minTemp = 24.5;
  const maxTemp = 34.5;
  const phase = ((hour - 5 + 24) % 24) / 24; // 0 at 5am
  const curve = Math.sin(phase * Math.PI); // 0 at 5am and 5pm, 1 at ~11am-2pm-ish
  const shaped = Math.pow(Math.max(curve, 0), 0.85); // sharpen peak slightly
  return clamp(minTemp + shaped * (maxTemp - minTemp) + dayWeatherOffset, 20, 40);
}

/** Outdoor relative humidity in %, inversely related to temperature, humid
 * baseline climate (never gets genuinely dry). */
export function outdoorHumidity(hour: number, dayWeatherOffset: number): number {
  const temp = outdoorTemperature(hour, dayWeatherOffset);
  // Roughly: hottest part of day -> lowest humidity, still humid overall
  const humidity = 92 - (temp - 24.5) * 2.6;
  return clamp(humidity, 50, 95);
}

/** Solar irradiance as a 0..1 fraction of rated capacity. Zero at night,
 * bell curve peaking at solar noon (~13:00), reduced on "cloudy" days. */
export function solarIrradianceFraction(hour: number, cloudFactor: number): number {
  const sunrise = 6;
  const sunset = 18.5;
  if (hour < sunrise || hour > sunset) return 0;
  const phase = (hour - sunrise) / (sunset - sunrise); // 0..1
  const curve = Math.sin(phase * Math.PI); // 0 at sunrise/sunset, 1 at solar noon
  return clamp(curve * cloudFactor, 0, 1);
}
