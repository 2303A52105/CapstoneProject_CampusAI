import { Schema, model, Document, Types } from 'mongoose';

export type BuildingType =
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

export type BuildingStatus = 'normal' | 'warning' | 'critical';

export interface IBuilding extends Document {
  _id: Types.ObjectId;
  name: string;
  code: string; // short unique code, e.g. "ENG-B"
  type: BuildingType;
  floors: number;
  totalAreaSqm: number;
  maxOccupancy: number;
  position3D: { x: number; y: number; z: number }; // digital twin placement
  hasSolar: boolean;
  hasHVAC: boolean;
  operatingHours: { start: string; end: string }; // "08:00" - "20:00"
  currentStatus: BuildingStatus;
  efficiencyScore: number; // 0-100, recomputed periodically
  createdAt: Date;
  updatedAt: Date;
}

const BuildingSchema = new Schema<IBuilding>(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    type: {
      type: String,
      enum: [
        'academic',
        'cs_block',
        'engineering_block',
        'library',
        'hostel',
        'canteen',
        'laboratory',
        'auditorium',
        'parking',
        'solar_field',
        'water_tank',
      ],
      required: true,
    },
    floors: { type: Number, default: 1, min: 0 },
    totalAreaSqm: { type: Number, required: true, min: 0 },
    maxOccupancy: { type: Number, required: true, min: 0 },
    position3D: {
      x: { type: Number, required: true },
      y: { type: Number, required: true },
      z: { type: Number, required: true },
    },
    hasSolar: { type: Boolean, default: false },
    hasHVAC: { type: Boolean, default: true },
    operatingHours: {
      start: { type: String, default: '08:00' },
      end: { type: String, default: '20:00' },
    },
    currentStatus: {
      type: String,
      enum: ['normal', 'warning', 'critical'],
      default: 'normal',
    },
    efficiencyScore: { type: Number, default: 100, min: 0, max: 100 },
  },
  { timestamps: true }
);

BuildingSchema.index({ type: 1 });
BuildingSchema.index({ currentStatus: 1 });

export default model<IBuilding>('Building', BuildingSchema);
