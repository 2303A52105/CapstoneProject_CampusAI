import { Schema, model, Document, Types } from 'mongoose';

export type AnomalySeverity = 'low' | 'medium' | 'high' | 'critical';
export type AnomalyStatus = 'open' | 'investigating' | 'resolved' | 'ignored';
export type AnomalyType =
  | 'high_energy_usage'
  | 'hvac_waste'
  | 'lighting_waste'
  | 'water_leak_suspected'
  | 'solar_underperformance'
  | 'occupancy_mismatch';

export interface IAnomaly extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  sensor?: Types.ObjectId;
  type: AnomalyType;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  detectedAt: Date;
  observedValue: number;
  expectedValue: number;
  deviationPct: number;
  probableCause: string;
  recommendedAction: string;
  detectionMethod: 'isolation_forest' | 'rolling_zscore' | 'rule_based';
  resolvedAt?: Date;
  resolvedBy?: Types.ObjectId;
}

const AnomalySchema = new Schema<IAnomaly>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    sensor: { type: Schema.Types.ObjectId, ref: 'Sensor' },
    type: {
      type: String,
      enum: [
        'high_energy_usage',
        'hvac_waste',
        'lighting_waste',
        'water_leak_suspected',
        'solar_underperformance',
        'occupancy_mismatch',
      ],
      required: true,
    },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], required: true },
    status: {
      type: String,
      enum: ['open', 'investigating', 'resolved', 'ignored'],
      default: 'open',
    },
    detectedAt: { type: Date, required: true, default: Date.now },
    observedValue: { type: Number, required: true },
    expectedValue: { type: Number, required: true },
    deviationPct: { type: Number, required: true },
    probableCause: { type: String, required: true },
    recommendedAction: { type: String, required: true },
    detectionMethod: {
      type: String,
      enum: ['isolation_forest', 'rolling_zscore', 'rule_based'],
      required: true,
    },
    resolvedAt: Date,
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

AnomalySchema.index({ building: 1, detectedAt: -1 });
AnomalySchema.index({ status: 1, severity: 1 });

export default model<IAnomaly>('Anomaly', AnomalySchema);
