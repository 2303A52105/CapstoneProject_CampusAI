/**
 * A small, fixed set of injected abnormal events. Each event overrides the
 * normal causal calculation for a specific building/sensor-category/time
 * window so the resulting SensorReading values are genuine statistical
 * outliers relative to the rest of the dataset — there is no "isAnomaly"
 * flag anywhere; the anomaly-detection model (Phase 6) is meant to discover
 * these the same way it would discover a real one.
 *
 * dayIndex is 0-based within the 7-day seed window (0 = first day generated).
 */
export interface AnomalyEvent {
  id: string;
  description: string;
  buildingCode: string;
  affectedCategories: Array<'hvac' | 'energy_meter' | 'water_flow' | 'temperature'>;
  dayIndex: number;
  startHour: number; // inclusive, decimal hours
  endHour: number; // exclusive, decimal hours
  multiplier: number; // applied to the normally-computed value
  forceOn?: boolean; // for hvac/lighting isOn fields
}

export const ANOMALY_EVENTS: AnomalyEvent[] = [
  {
    id: 'cse-hvac-after-hours',
    description:
      'CSE Block: HVAC in Computer Lab 2 left running overnight despite the building being empty.',
    buildingCode: 'CSE',
    affectedCategories: ['hvac', 'energy_meter'],
    dayIndex: 2,
    startHour: 1,
    endHour: 4,
    multiplier: 6.5, // near-empty baseline HVAC blown up to a full-load draw
    forceOn: true,
  },
  {
    id: 'hostel-water-leak',
    description: 'Hostel Block: suspected pipeline leak causing abnormal overnight water flow.',
    buildingCode: 'HOSTEL',
    affectedCategories: ['water_flow'],
    dayIndex: 4,
    startHour: 2,
    endHour: 5,
    multiplier: 4.2,
  },
  {
    id: 'mech-night-load',
    description:
      'Mechanical Block: unexplained high electricity draw late at night with negligible occupancy (equipment left energized).',
    buildingCode: 'MECH',
    affectedCategories: ['energy_meter'],
    dayIndex: 5,
    startHour: 23,
    endHour: 24.5, // wraps into next day, handled by generator via modulo
    multiplier: 3.1,
  },
  {
    id: 'ece-hvac-temperature-fault',
    description:
      'ECE Block: HVAC running at high load while room temperature remains abnormally high, suggesting a faulty unit.',
    buildingCode: 'ECE',
    affectedCategories: ['hvac', 'temperature'],
    dayIndex: 3,
    startHour: 13,
    endHour: 15,
    multiplier: 1.8,
  },
];

/** Look up any anomaly events active for a given building/category/time. */
export function findActiveAnomalies(
  buildingCode: string,
  category: string,
  dayIndex: number,
  hourDecimal: number
): AnomalyEvent[] {
  return ANOMALY_EVENTS.filter((event) => {
    if (event.buildingCode !== buildingCode) return false;
    if (!event.affectedCategories.includes(category as AnomalyEvent['affectedCategories'][number]))
      return false;
    // Handle windows that wrap past midnight (endHour > 24)
    if (event.endHour > 24) {
      const inFirstDay =
        event.dayIndex === dayIndex && hourDecimal >= event.startHour && hourDecimal < 24;
      const inSecondDay =
        event.dayIndex + 1 === dayIndex && hourDecimal < event.endHour - 24;
      return inFirstDay || inSecondDay;
    }
    return event.dayIndex === dayIndex && hourDecimal >= event.startHour && hourDecimal < event.endHour;
  });
}
