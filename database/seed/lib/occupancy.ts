import { clamp } from './prng';

export type OccupancyPattern =
  | 'academic' // classrooms/offices: weekday 9-5 bell curve, near-empty weekends
  | 'lab_heavy' // engineering/CS blocks: similar to academic but longer tail into evening
  | 'library' // long hours, moderate weekend traffic, doesn't fully empty
  | 'residential' // hostel: high at night/early morning/evening, low during class hours
  | 'foodservice' // cafeteria: sharp peaks at meal times
  | 'event_venue'; // auditorium: empty except a few scheduled event windows

export interface OccupancyContext {
  hour: number; // 0-23
  minute: number; // 0-59, used for smoother sub-hour ramps
  isWeekend: boolean;
  dayIndex: number; // 0-6 within the 7-day seed window
  dayOfWeek: number; // campus-local, 0 = Sunday ... 6 = Saturday; used for event scheduling
}

function smoothRamp(x: number): number {
  // smoothstep, keeps ramps from looking like hard step-functions
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Returns occupancy as a fraction of maxOccupancy (0..1). This is the single
 * source of truth that lighting, HVAC, and the occupancy sensor readings all
 * derive from, so they stay causally consistent with each other.
 */
export function occupancyFraction(pattern: OccupancyPattern, ctx: OccupancyContext): number {
  const t = ctx.hour + ctx.minute / 60;

  switch (pattern) {
    case 'academic': {
      if (ctx.isWeekend) return 0.04 + 0.05 * smoothRamp((t - 9) / 4) * smoothRamp((17 - t) / 4);
      const rampUp = smoothRamp((t - 7.5) / 1.5);
      const rampDown = smoothRamp((18 - t) / 1.5);
      return clamp(0.03 + 0.92 * rampUp * rampDown, 0.02, 0.95);
    }
    case 'lab_heavy': {
      if (ctx.isWeekend) return 0.06 + 0.08 * smoothRamp((t - 10) / 3) * smoothRamp((16 - t) / 3);
      const rampUp = smoothRamp((t - 8) / 1.5);
      const rampDown = smoothRamp((19.5 - t) / 2); // labs run later than classrooms
      return clamp(0.04 + 0.9 * rampUp * rampDown, 0.03, 0.93);
    }
    case 'library': {
      const weekendFactor = ctx.isWeekend ? 0.55 : 1.0;
      const rampUp = smoothRamp((t - 8) / 1.5);
      const rampDown = smoothRamp((21 - t) / 1.5); // open into the evening
      return clamp(0.05 + 0.75 * rampUp * rampDown * weekendFactor, 0.03, 0.85);
    }
    case 'residential': {
      // This is PRESENCE (how many students are physically in the building),
      // which is genuinely highest at night while asleep. Do not use this to
      // drive lighting/water/equipment demand — use activityFraction() below
      // for that, since presence and active usage diverge sharply overnight.
      const night = smoothRamp((t - 22) / 2) + smoothRamp((6 - t) / 2); // wraps around midnight
      const morning = smoothRamp((t - 6) / 1) * smoothRamp((9 - t) / 1.5) * 0.5;
      const daytimeFloor = ctx.isWeekend ? 0.35 : 0.15;
      const evening = smoothRamp((t - 17) / 1.5) * smoothRamp((22 - t) / 1.5);
      const base = clamp(Math.max(night, morning, evening, daytimeFloor * 0.6), 0, 1);
      return clamp(0.15 + 0.8 * base, 0.15, 0.95);
    }
    case 'foodservice': {
      const breakfast = smoothRamp((t - 7.25) / 0.75) * smoothRamp((9 - t) / 0.75);
      const lunch = smoothRamp((t - 12) / 1) * smoothRamp((14.5 - t) / 1);
      const dinner = smoothRamp((t - 19) / 1) * smoothRamp((21 - t) / 1);
      const peak = Math.max(breakfast, lunch, dinner);
      const weekendFactor = ctx.isWeekend ? 0.8 : 1.0;
      return clamp(0.03 + 0.85 * peak * weekendFactor, 0.02, 0.9);
    }
    case 'event_venue': {
      // Scheduled events on a fixed weekly calendar: a Wednesday-afternoon
      // seminar and a Saturday-evening function. Empty otherwise. (Calendar
      // based, so a 7-day window always contains both regardless of start day.)
      const isSeminarDay = ctx.dayOfWeek === 3;
      const isFunctionDay = ctx.dayOfWeek === 6;
      if (isSeminarDay) {
        const win = smoothRamp((t - 14) / 0.5) * smoothRamp((17 - t) / 0.5);
        return clamp(win * 0.9, 0.01, 0.9);
      }
      if (isFunctionDay) {
        const win = smoothRamp((t - 18) / 0.5) * smoothRamp((21.5 - t) / 0.5);
        return clamp(win * 0.85, 0.01, 0.85);
      }
      return 0.01;
    }
    default:
      return 0.05;
  }
}

/**
 * Fraction (0..1) of people who are AWAKE AND ACTIVE — i.e. actually using
 * lights, water, common-room equipment — as opposed to merely present.
 * For every pattern except residential this is identical to presence
 * (occupancyFraction), since in a classroom/lab/library/cafeteria being
 * present already implies being active. Only the hostel needs a separate
 * curve: presence stays high overnight (students asleep in their rooms),
 * but activity should collapse to near-zero overnight and peak during the
 * morning/evening routine windows instead.
 */
export function activityFraction(pattern: OccupancyPattern, ctx: OccupancyContext): number {
  if (pattern !== 'residential') return occupancyFraction(pattern, ctx);

  const t = ctx.hour + ctx.minute / 60;
  const morningRoutine = smoothRamp((t - 6) / 1) * smoothRamp((9 - t) / 1.5); // getting ready
  const eveningRoutine = smoothRamp((t - 17.5) / 1) * smoothRamp((22.5 - t) / 1.5); // back from class, showers, common room
  const daytimeTrickle = ctx.isWeekend ? 0.22 : 0.06; // some students around during the day
  const nightFloor = 0.03; // a few lights/fans/phone chargers left on
  const base = Math.max(morningRoutine, eveningRoutine, daytimeTrickle * 0.5, nightFloor);
  return clamp(base, 0.02, 0.95);
}
