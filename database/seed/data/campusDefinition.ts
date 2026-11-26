import { OccupancyPattern } from '../lib/occupancy';
import { BuildingEnergyProfile } from '../lib/energyModel';

export interface RoomBlueprint {
  name: string;
  floor: number;
  type: 'classroom' | 'lab' | 'office' | 'hostel_room' | 'common_area' | 'server_room' | 'library_hall' | 'kitchen';
  areaSqm: number;
  maxCapacity: number;
}

export interface SensorBlueprint {
  suffix: string; // e.g. "ENERGY-01" -> sensorId becomes "<buildingCode>-ENERGY-01"
  category:
    | 'energy_meter'
    | 'temperature'
    | 'humidity'
    | 'co2'
    | 'occupancy'
    | 'hvac'
    | 'lighting'
    | 'water_flow'
    | 'water_tank_level'
    | 'solar_inverter';
  unit: string;
  roomName?: string; // links to a RoomBlueprint.name in the same building, if applicable
  metadata?: Record<string, unknown>;
}

export interface BuildingBlueprint {
  code: string;
  name: string;
  type:
    | 'academic'
    | 'cs_block'
    | 'engineering_block'
    | 'library'
    | 'hostel'
    | 'canteen'
    | 'laboratory'
    | 'auditorium'
    | 'parking'
    | 'solar_field'
    | 'water_tank';
  floors: number;
  totalAreaSqm: number;
  maxOccupancy: number;
  position3D: { x: number; y: number; z: number };
  hasSolar: boolean;
  hasHVAC: boolean;
  operatingHours: { start: string; end: string };
  occupancyPattern: OccupancyPattern;
  energyProfile: BuildingEnergyProfile;
  waterProfile?: { peakFlowLpm: number; baseFlowLpm: number; tankCapacityLiters?: number };
  rooms: RoomBlueprint[];
  sensors: SensorBlueprint[];
}

// Campus laid out on a simple grid for the digital twin (units: metres, y = elevation).
export const CAMPUS: BuildingBlueprint[] = [
  {
    code: 'ADMIN',
    name: 'Administration Block',
    type: 'academic',
    floors: 3,
    totalAreaSqm: 2400,
    maxOccupancy: 180,
    position3D: { x: 0, y: 0, z: 0 },
    hasSolar: true,
    hasHVAC: true,
    operatingHours: { start: '09:00', end: '17:30' },
    occupancyPattern: 'academic',
    energyProfile: {
      baseloadKw: 4,
      hvacRatedKw: 22,
      lightingRatedKw: 6,
      equipmentRatedKw: 3,
      hasHVAC: true,
      hasSolar: true,
      solarCapacityKw: 15,
    },
    rooms: [
      { name: 'Reception', floor: 0, type: 'common_area', areaSqm: 60, maxCapacity: 20 },
      { name: 'Admin Office 1', floor: 0, type: 'office', areaSqm: 40, maxCapacity: 8 },
      { name: 'Admin Office 2', floor: 1, type: 'office', areaSqm: 40, maxCapacity: 8 },
      { name: 'Accounts Office', floor: 1, type: 'office', areaSqm: 45, maxCapacity: 10 },
      { name: 'Conference Room', floor: 2, type: 'office', areaSqm: 70, maxCapacity: 25 },
      { name: 'Server Room', floor: 2, type: 'server_room', areaSqm: 25, maxCapacity: 2 },
      { name: "Principal's Office", floor: 2, type: 'office', areaSqm: 50, maxCapacity: 6 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Reception' },
      { suffix: 'TEMP-02', category: 'temperature', unit: '°C', roomName: 'Conference Room' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Reception' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Reception' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'Conference Room' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
      { suffix: 'SOLAR-01', category: 'solar_inverter', unit: 'kW', metadata: { ratedKw: 15 } },
    ],
  },
  {
    code: 'CSE',
    name: 'CSE / Engineering Block',
    type: 'cs_block',
    floors: 4,
    totalAreaSqm: 4200,
    maxOccupancy: 640,
    position3D: { x: 60, y: 0, z: 0 },
    hasSolar: false,
    hasHVAC: true,
    operatingHours: { start: '08:00', end: '19:30' },
    occupancyPattern: 'lab_heavy',
    energyProfile: {
      baseloadKw: 6,
      hvacRatedKw: 38,
      lightingRatedKw: 10,
      equipmentRatedKw: 26, // computer labs draw a lot even partially occupied
      hasHVAC: true,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    rooms: [
      { name: 'Classroom A101', floor: 0, type: 'classroom', areaSqm: 65, maxCapacity: 60 },
      { name: 'Classroom A102', floor: 0, type: 'classroom', areaSqm: 65, maxCapacity: 60 },
      { name: 'Classroom B201', floor: 1, type: 'classroom', areaSqm: 65, maxCapacity: 60 },
      { name: 'Classroom B202', floor: 1, type: 'classroom', areaSqm: 65, maxCapacity: 60 },
      { name: 'Computer Lab 1', floor: 1, type: 'lab', areaSqm: 90, maxCapacity: 50 },
      { name: 'Computer Lab 2', floor: 2, type: 'lab', areaSqm: 90, maxCapacity: 50 },
      { name: 'Computer Lab 3', floor: 2, type: 'lab', areaSqm: 90, maxCapacity: 50 },
      { name: 'AI/ML Lab', floor: 3, type: 'lab', areaSqm: 80, maxCapacity: 40 },
      { name: 'Faculty Room 1', floor: 3, type: 'office', areaSqm: 40, maxCapacity: 12 },
      { name: 'Faculty Room 2', floor: 3, type: 'office', areaSqm: 40, maxCapacity: 12 },
      { name: 'HOD Office', floor: 3, type: 'office', areaSqm: 30, maxCapacity: 4 },
      { name: 'Server Room', floor: 0, type: 'server_room', areaSqm: 20, maxCapacity: 2 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'ENERGY-02', category: 'energy_meter', unit: 'kW', roomName: 'Computer Lab 2' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Computer Lab 1' },
      { suffix: 'TEMP-02', category: 'temperature', unit: '°C', roomName: 'Classroom A101' },
      { suffix: 'TEMP-03', category: 'temperature', unit: '°C', roomName: 'AI/ML Lab' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Computer Lab 1' },
      { suffix: 'CO2-01', category: 'co2', unit: 'ppm', roomName: 'Server Room' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Computer Lab 1' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'Computer Lab 2' },
      { suffix: 'OCC-03', category: 'occupancy', unit: 'people', roomName: 'Computer Lab 3' },
      { suffix: 'OCC-04', category: 'occupancy', unit: 'people', roomName: 'Classroom A101' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'HVAC-02', category: 'hvac', unit: 'kW', roomName: 'Computer Lab 2' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
      { suffix: 'LIGHT-02', category: 'lighting', unit: 'kW', roomName: 'AI/ML Lab' },
    ],
  },
  {
    code: 'ECE',
    name: 'ECE Block',
    type: 'engineering_block',
    floors: 3,
    totalAreaSqm: 3100,
    maxOccupancy: 420,
    position3D: { x: 60, y: 0, z: 45 },
    hasSolar: false,
    hasHVAC: true,
    operatingHours: { start: '08:00', end: '18:00' },
    occupancyPattern: 'lab_heavy',
    energyProfile: {
      baseloadKw: 5,
      hvacRatedKw: 26,
      lightingRatedKw: 8,
      equipmentRatedKw: 14,
      hasHVAC: true,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    rooms: [
      { name: 'Classroom C101', floor: 0, type: 'classroom', areaSqm: 60, maxCapacity: 55 },
      { name: 'Classroom C102', floor: 0, type: 'classroom', areaSqm: 60, maxCapacity: 55 },
      { name: 'Classroom C201', floor: 1, type: 'classroom', areaSqm: 60, maxCapacity: 55 },
      { name: 'Electronics Lab', floor: 1, type: 'lab', areaSqm: 85, maxCapacity: 45 },
      { name: 'Communication Lab', floor: 2, type: 'lab', areaSqm: 85, maxCapacity: 40 },
      { name: 'Microprocessor Lab', floor: 2, type: 'lab', areaSqm: 75, maxCapacity: 35 },
      { name: 'Faculty Room 1', floor: 2, type: 'office', areaSqm: 40, maxCapacity: 12 },
      { name: 'Faculty Room 2', floor: 2, type: 'office', areaSqm: 40, maxCapacity: 12 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Electronics Lab' },
      { suffix: 'TEMP-02', category: 'temperature', unit: '°C', roomName: 'Communication Lab' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Electronics Lab' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Electronics Lab' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'Classroom C101' },
      { suffix: 'OCC-03', category: 'occupancy', unit: 'people', roomName: 'Microprocessor Lab' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
    ],
  },
  {
    code: 'MECH',
    name: 'Mechanical / Core Engineering Block',
    type: 'engineering_block',
    floors: 3,
    totalAreaSqm: 3400,
    maxOccupancy: 380,
    position3D: { x: 100, y: 0, z: 45 },
    hasSolar: false,
    hasHVAC: true,
    operatingHours: { start: '08:00', end: '18:00' },
    occupancyPattern: 'academic',
    energyProfile: {
      // Workshops: lower HVAC need (open bays), higher baseload/equipment (machinery)
      baseloadKw: 9,
      hvacRatedKw: 14,
      lightingRatedKw: 9,
      equipmentRatedKw: 20,
      hasHVAC: true,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    rooms: [
      { name: 'Classroom D101', floor: 0, type: 'classroom', areaSqm: 60, maxCapacity: 55 },
      { name: 'Classroom D102', floor: 0, type: 'classroom', areaSqm: 60, maxCapacity: 55 },
      { name: 'Machine Workshop', floor: 0, type: 'lab', areaSqm: 150, maxCapacity: 40 },
      { name: 'Fabrication Workshop', floor: 1, type: 'lab', areaSqm: 140, maxCapacity: 35 },
      { name: 'CAD Lab', floor: 2, type: 'lab', areaSqm: 80, maxCapacity: 40 },
      { name: 'Faculty Room 1', floor: 2, type: 'office', areaSqm: 40, maxCapacity: 12 },
      { name: 'Faculty Room 2', floor: 2, type: 'office', areaSqm: 40, maxCapacity: 12 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Machine Workshop' },
      { suffix: 'TEMP-02', category: 'temperature', unit: '°C', roomName: 'CAD Lab' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Machine Workshop' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Machine Workshop' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'CAD Lab' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
    ],
  },
  {
    code: 'LIB',
    name: 'Library',
    type: 'library',
    floors: 2,
    totalAreaSqm: 2200,
    maxOccupancy: 300,
    position3D: { x: 0, y: 0, z: 60 },
    hasSolar: true,
    hasHVAC: true,
    operatingHours: { start: '08:00', end: '21:00' },
    occupancyPattern: 'library',
    energyProfile: {
      baseloadKw: 3,
      hvacRatedKw: 18,
      lightingRatedKw: 7,
      equipmentRatedKw: 2,
      hasHVAC: true,
      hasSolar: true,
      solarCapacityKw: 10,
    },
    rooms: [
      { name: 'Reading Hall - Ground', floor: 0, type: 'library_hall', areaSqm: 400, maxCapacity: 150 },
      { name: 'Reading Hall - First Floor', floor: 1, type: 'library_hall', areaSqm: 350, maxCapacity: 120 },
      { name: 'Stack Area', floor: 1, type: 'common_area', areaSqm: 200, maxCapacity: 20 },
      { name: 'Digital Library', floor: 0, type: 'lab', areaSqm: 90, maxCapacity: 30 },
      { name: 'Staff Room', floor: 0, type: 'office', areaSqm: 35, maxCapacity: 8 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Reading Hall - Ground' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Stack Area' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Reading Hall - Ground' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'Reading Hall - First Floor' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
      { suffix: 'SOLAR-01', category: 'solar_inverter', unit: 'kW', metadata: { ratedKw: 10 } },
    ],
  },
  {
    code: 'AUD',
    name: 'Auditorium',
    type: 'auditorium',
    floors: 1,
    totalAreaSqm: 1500,
    maxOccupancy: 500,
    position3D: { x: 30, y: 0, z: 90 },
    hasSolar: false,
    hasHVAC: true,
    operatingHours: { start: '09:00', end: '21:00' },
    occupancyPattern: 'event_venue',
    energyProfile: {
      baseloadKw: 2,
      hvacRatedKw: 30,
      lightingRatedKw: 12,
      equipmentRatedKw: 4, // stage/AV equipment
      hasHVAC: true,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    rooms: [
      { name: 'Main Hall', floor: 0, type: 'common_area', areaSqm: 1100, maxCapacity: 480 },
      { name: 'Green Room', floor: 0, type: 'office', areaSqm: 40, maxCapacity: 15 },
      { name: 'Control Room', floor: 0, type: 'server_room', areaSqm: 20, maxCapacity: 3 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Main Hall' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Main Hall' },
      { suffix: 'HVAC-01', category: 'hvac', unit: 'kW' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
    ],
  },
  {
    code: 'CAFE',
    name: 'Cafeteria',
    type: 'canteen',
    floors: 1,
    totalAreaSqm: 900,
    maxOccupancy: 250,
    position3D: { x: -40, y: 0, z: 60 },
    hasSolar: false,
    hasHVAC: false,
    operatingHours: { start: '07:00', end: '21:30' },
    occupancyPattern: 'foodservice',
    energyProfile: {
      baseloadKw: 3,
      hvacRatedKw: 0,
      lightingRatedKw: 5,
      equipmentRatedKw: 12, // kitchen equipment: refrigeration, cooking
      hasHVAC: false,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    waterProfile: { peakFlowLpm: 18, baseFlowLpm: 2, tankCapacityLiters: 5000 },
    rooms: [
      { name: 'Dining Hall', floor: 0, type: 'common_area', areaSqm: 500, maxCapacity: 220 },
      { name: 'Kitchen', floor: 0, type: 'kitchen', areaSqm: 250, maxCapacity: 20 },
      { name: 'Store Room', floor: 0, type: 'common_area', areaSqm: 80, maxCapacity: 5 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Kitchen' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Dining Hall' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
      { suffix: 'WATER-01', category: 'water_flow', unit: 'L/min', roomName: 'Kitchen' },
    ],
  },
  {
    code: 'HOSTEL',
    name: 'Hostel Block',
    type: 'hostel',
    floors: 4,
    totalAreaSqm: 5200,
    maxOccupancy: 600,
    position3D: { x: -40, y: 0, z: 0 },
    hasSolar: false,
    hasHVAC: false, // residential rooms: fans, not centralized AC
    operatingHours: { start: '00:00', end: '23:59' },
    occupancyPattern: 'residential',
    energyProfile: {
      baseloadKw: 8,
      hvacRatedKw: 0,
      lightingRatedKw: 14,
      equipmentRatedKw: 6, // common-room TVs, water heaters, washing machines
      hasHVAC: false,
      hasSolar: false,
      solarCapacityKw: 0,
    },
    waterProfile: { peakFlowLpm: 45, baseFlowLpm: 4, tankCapacityLiters: 20000 },
    rooms: [
      { name: 'Room 101', floor: 0, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 102', floor: 0, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 201', floor: 1, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 202', floor: 1, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 301', floor: 2, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 302', floor: 2, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 401', floor: 3, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Room 402', floor: 3, type: 'hostel_room', areaSqm: 18, maxCapacity: 3 },
      { name: 'Common Room', floor: 0, type: 'common_area', areaSqm: 100, maxCapacity: 60 },
      { name: 'Mess Hall', floor: 0, type: 'kitchen', areaSqm: 300, maxCapacity: 200 },
      { name: "Warden's Office", floor: 0, type: 'office', areaSqm: 25, maxCapacity: 4 },
    ],
    sensors: [
      { suffix: 'ENERGY-01', category: 'energy_meter', unit: 'kW' },
      { suffix: 'ENERGY-02', category: 'energy_meter', unit: 'kW', roomName: 'Mess Hall' },
      { suffix: 'TEMP-01', category: 'temperature', unit: '°C', roomName: 'Common Room' },
      { suffix: 'HUM-01', category: 'humidity', unit: '%', roomName: 'Common Room' },
      { suffix: 'OCC-01', category: 'occupancy', unit: 'people', roomName: 'Common Room' },
      { suffix: 'OCC-02', category: 'occupancy', unit: 'people', roomName: 'Mess Hall' },
      { suffix: 'LIGHT-01', category: 'lighting', unit: 'kW' },
      { suffix: 'WATER-01', category: 'water_flow', unit: 'L/min' },
      { suffix: 'WATER-TANK-01', category: 'water_tank_level', unit: '%' },
    ],
  },
];
