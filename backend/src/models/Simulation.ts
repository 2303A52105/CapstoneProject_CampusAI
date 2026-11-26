import { Schema, model, Document, Types } from 'mongoose';

/**
 * Stores a single What-If simulation run so results can be revisited/shared.
 * `parameters` holds the deltas the admin chose; `result` holds the computed
 * before/after comparison.
 */
export interface ISimulationParameters {
  hvacReductionPct?: number;
  lightingReductionPct?: number;
  solarCapacityIncreasePct?: number;
  operatingHoursShiftMin?: number;
  hostelConsumptionReductionPct?: number;
  waterConsumptionReductionPct?: number;
  occupancyChangePct?: number;
  targetBuildings?: Types.ObjectId[]; // empty/undefined = whole campus
}

export interface ISimulationResult {
  beforeEnergyKwhPerDay: number;
  beforeCostInrPerDay: number;
  afterEnergyKwhPerDay: number;
  afterCostInrPerDay: number;
  energySavedKwhPerDay: number;
  costSavedInrPerDay: number;
  costSavedInrPerMonth: number;
  co2ReductionKgPerMonth: number;
  // Optional extras (water + per-building breakdown) added in Phase 3
  beforeWaterLitersPerDay?: number;
  afterWaterLitersPerDay?: number;
  waterSavedLitersPerDay?: number;
  waterCostSavedInrPerMonth?: number;
  breakdown?: unknown[];
}

export interface ISimulation extends Document {
  _id: Types.ObjectId;
  createdBy: Types.ObjectId;
  label: string;
  parameters: ISimulationParameters;
  result: ISimulationResult;
  createdAt: Date;
}

const SimulationSchema = new Schema<ISimulation>(
  {
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    label: { type: String, required: true },
    parameters: {
      hvacReductionPct: Number,
      lightingReductionPct: Number,
      solarCapacityIncreasePct: Number,
      operatingHoursShiftMin: Number,
      hostelConsumptionReductionPct: Number,
      waterConsumptionReductionPct: Number,
      occupancyChangePct: Number,
      targetBuildings: [{ type: Schema.Types.ObjectId, ref: 'Building' }],
    },
    result: {
      beforeEnergyKwhPerDay: { type: Number, required: true },
      beforeCostInrPerDay: { type: Number, required: true },
      afterEnergyKwhPerDay: { type: Number, required: true },
      afterCostInrPerDay: { type: Number, required: true },
      energySavedKwhPerDay: { type: Number, required: true },
      costSavedInrPerDay: { type: Number, required: true },
      costSavedInrPerMonth: { type: Number, required: true },
      co2ReductionKgPerMonth: { type: Number, required: true },
      beforeWaterLitersPerDay: Number,
      afterWaterLitersPerDay: Number,
      waterSavedLitersPerDay: Number,
      waterCostSavedInrPerMonth: Number,
      breakdown: { type: [Schema.Types.Mixed], default: undefined },
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

SimulationSchema.index({ createdBy: 1, createdAt: -1 });

export default model<ISimulation>('Simulation', SimulationSchema);
