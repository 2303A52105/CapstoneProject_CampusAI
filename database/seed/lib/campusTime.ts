/**
 * Campus clock. All diurnal behaviour (occupancy, lighting, solar, HVAC) is
 * defined in *campus-local* time, independent of the machine's timezone, so
 * the seed, the live simulator and Docker containers (which run in UTC) all
 * agree. Default is India Standard Time (UTC+05:30 = 330 minutes).
 *
 * Hourly rollup buckets are always aligned to UTC hours (see rollup service).
 */
export const CAMPUS_UTC_OFFSET_MINUTES = Number(process.env.CAMPUS_UTC_OFFSET_MINUTES ?? 330);

export interface CampusClock {
  hour: number; // 0-23, campus-local
  minute: number; // 0-59
  dayOfWeek: number; // 0 = Sunday ... 6 = Saturday, campus-local
}

export function campusClock(date: Date, offsetMinutes = CAMPUS_UTC_OFFSET_MINUTES): CampusClock {
  const local = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes(), dayOfWeek: local.getUTCDay() };
}

/** Start (as a real UTC instant) of the campus-local calendar day containing `date`. */
export function startOfCampusDay(date: Date, offsetMinutes = CAMPUS_UTC_OFFSET_MINUTES): Date {
  const shifted = date.getTime() + offsetMinutes * 60 * 1000;
  const dayStartShifted = Math.floor(shifted / 86400000) * 86400000;
  return new Date(dayStartShifted - offsetMinutes * 60 * 1000);
}
