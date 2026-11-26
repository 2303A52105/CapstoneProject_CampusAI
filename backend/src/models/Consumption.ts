import { Schema, model, Document, Types } from 'mongoose';

/**
 * Hourly rollup of energy readings per building. This is what predictions,
 * building analytics, and reports query against for anything older than
 * 6 days — raw SensorReadings are only guaranteed to exist up to the
 * 7-day TTL boundary, and are rolled up into these documents before that.
 */
export interface IEnergyConsumption extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  hourStart: Date; // truncated to the hour
  totalKwh: number;
  avgPowerKw: number;
  peakPowerKw: number;
  hvacKwh: number;
  lightingKwh: number;
  solarGeneratedKwh: number;
  gridDrawKwh: number;
  avgOccupancy: number;
  avgTemperature: number;
  costInr: number;
  createdAt: Date;
}

const EnergyConsumptionSchema = new Schema<IEnergyConsumption>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    hourStart: { type: Date, required: true },
    totalKwh: { type: Number, required: true, min: 0 },
    avgPowerKw: { type: Number, required: true, min: 0 },
    peakPowerKw: { type: Number, required: true, min: 0 },
    hvacKwh: { type: Number, default: 0, min: 0 },
    lightingKwh: { type: Number, default: 0, min: 0 },
    solarGeneratedKwh: { type: Number, default: 0, min: 0 },
    gridDrawKwh: { type: Number, default: 0, min: 0 },
    avgOccupancy: { type: Number, default: 0, min: 0 },
    avgTemperature: { type: Number, default: 0 },
    costInr: { type: Number, required: true, min: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

EnergyConsumptionSchema.index({ building: 1, hourStart: -1 }, { unique: true });

export interface IWaterConsumption extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  hourStart: Date;
  totalLiters: number;
  avgFlowRateLpm: number;
  peakFlowRateLpm: number;
  tankLevelPct?: number;
  createdAt: Date;
}

const WaterConsumptionSchema = new Schema<IWaterConsumption>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    hourStart: { type: Date, required: true },
    totalLiters: { type: Number, required: true, min: 0 },
    avgFlowRateLpm: { type: Number, required: true, min: 0 },
    peakFlowRateLpm: { type: Number, required: true, min: 0 },
    tankLevelPct: { type: Number, min: 0, max: 100 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

WaterConsumptionSchema.index({ building: 1, hourStart: -1 }, { unique: true });

export const EnergyConsumption = model<IEnergyConsumption>(
  'EnergyConsumption',
  EnergyConsumptionSchema
);
export const WaterConsumption = model<IWaterConsumption>(
  'WaterConsumption',
  WaterConsumptionSchema
);
