import { clamp } from './prng';

export interface BuildingEnergyProfile {
  baseloadKw: number; // always-on load: corridors, servers, fridges, standby equipment
  hvacRatedKw: number; // full-load HVAC power for this building
  lightingRatedKw: number; // full-load lighting power for this building
  equipmentRatedKw: number; // labs/workshops/kitchen equipment, scales with occupancy
  hasHVAC: boolean;
  hasSolar: boolean;
  solarCapacityKw: number;
}

/**
 * HVAC power draw (kW). Scales with occupancy (more people -> more cooling
 * load) AND with outdoor temperature relative to a comfort setpoint (hotter
 * outside -> compressor works harder). Roughly off outside operating hours.
 */
export function hvacPowerKw(
  profile: BuildingEnergyProfile,
  occupancyFrac: number,
  outdoorTempC: number,
  isOperatingHour: boolean
): number {
  if (!profile.hasHVAC) return 0;
  if (!isOperatingHour && occupancyFrac < 0.1) return 0; // off when closed & empty

  const setpointC = 24;
  const tempLoad = clamp((outdoorTempC - setpointC) / 10, 0, 1.4); // >1 on very hot days
  const occupancyLoad = clamp(0.35 + 0.65 * occupancyFrac, 0.35, 1);
  const fraction = clamp(0.15 + 0.55 * tempLoad + 0.45 * occupancyLoad - 0.3, 0, 1.1);
  return profile.hvacRatedKw * fraction;
}

/** Lighting power (kW). Occupied + dark = full load; occupied + daylight =
 * partial load; empty = near zero (a small amount for safety/corridor lights). */
export function lightingPowerKw(
  profile: BuildingEnergyProfile,
  occupancyFrac: number,
  hour: number
): number {
  const isDaylight = hour >= 7 && hour <= 17.5;
  if (occupancyFrac < 0.05) return profile.lightingRatedKw * 0.03; // corridor/safety lighting
  const daylightDiscount = isDaylight ? 0.35 : 1.0;
  return profile.lightingRatedKw * clamp(occupancyFrac * 1.1, 0.1, 1) * daylightDiscount;
}

/** Lab/workshop/kitchen equipment power, scales with occupancy but has a
 * higher floor than lighting since some equipment idles rather than switching off. */
export function equipmentPowerKw(profile: BuildingEnergyProfile, occupancyFrac: number): number {
  if (profile.equipmentRatedKw <= 0) return 0;
  return profile.equipmentRatedKw * clamp(0.2 + 0.8 * occupancyFrac, 0.2, 1);
}

/** Total building electrical power (kW) = baseload + HVAC + lighting + equipment. */
export function totalBuildingPowerKw(
  profile: BuildingEnergyProfile,
  hvacKw: number,
  lightingKw: number,
  equipmentKw: number
): number {
  return profile.baseloadKw + hvacKw + lightingKw + equipmentKw;
}

/** Solar generation (kW) from capacity and irradiance fraction. */
export function solarGenerationKw(profile: BuildingEnergyProfile, irradianceFraction: number): number {
  if (!profile.hasSolar) return 0;
  return profile.solarCapacityKw * irradianceFraction;
}

export interface WaterProfile {
  peakFlowLpm: number; // peak flow rate during heavy-use windows
  baseFlowLpm: number; // trickle/background usage
}

/** Water flow rate (L/min), scaled by occupancy — more people showering,
 * cooking, using restrooms. */
export function waterFlowLpm(profile: WaterProfile, occupancyFrac: number): number {
  return profile.baseFlowLpm + profile.peakFlowLpm * clamp(occupancyFrac, 0, 1);
}

/**
 * Tank level as a percentage, modelled as draining proportional to
 * cumulative flow since the last refill, then refilling in a burst once it
 * drops below 25% (mimicking an automatic pump). `drainedSinceRefillL`
 * carries state across calls (passed in/out by the caller each tick).
 */
export function nextTankLevelPct(
  currentPct: number,
  litersDrainedThisTick: number,
  tankCapacityLiters: number
): number {
  let pct = currentPct - (litersDrainedThisTick / tankCapacityLiters) * 100;
  if (pct <= 25) {
    pct = 95; // pump kicks in and refills
  }
  return clamp(pct, 0, 100);
}
