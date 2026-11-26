import { Schema, model, Document, Types } from 'mongoose';

export type SensorCategory =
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

export interface ISensor extends Document {
  _id: Types.ObjectId;
  sensorId: string; // human-readable unique id, e.g. "ENG-B-ENERGY-01"
  building: Types.ObjectId;
  room?: Types.ObjectId;
  category: SensorCategory;
  unit: string; // "kWh", "°C", "%", "L/min", etc.
  isActive: boolean;
  metadata: Record<string, unknown>; // e.g. { ratedPowerKw: 5 } for HVAC
  createdAt: Date;
  updatedAt: Date;
}

const SensorSchema = new Schema<ISensor>(
  {
    sensorId: { type: String, required: true, unique: true, trim: true },
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    room: { type: Schema.Types.ObjectId, ref: 'Room' },
    category: {
      type: String,
      enum: [
        'energy_meter',
        'temperature',
        'humidity',
        'co2',
        'occupancy',
        'hvac',
        'lighting',
        'water_flow',
        'water_tank_level',
        'solar_inverter',
      ],
      required: true,
    },
    unit: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

SensorSchema.index({ building: 1, category: 1 });

export default model<ISensor>('Sensor', SensorSchema);
