import { Schema, model, Document, Types } from 'mongoose';

export type PredictionResource = 'electricity' | 'water';
export type PredictionHorizon = '1h' | '6h' | '24h' | '7d';

export interface IPrediction extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  resource: PredictionResource;
  horizon: PredictionHorizon;
  generatedAt: Date;
  targetTimestamp: Date;
  predictedValue: number;
  confidenceLow?: number;
  confidenceHigh?: number;
  modelName: string; // e.g. "xgboost_v1"
  modelMetrics: { mae: number; rmse: number; r2: number };
  actualValue?: number; // filled in later for backtesting accuracy display
}

const PredictionSchema = new Schema<IPrediction>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    resource: { type: String, enum: ['electricity', 'water'], required: true },
    horizon: { type: String, enum: ['1h', '6h', '24h', '7d'], required: true },
    generatedAt: { type: Date, required: true, default: Date.now },
    targetTimestamp: { type: Date, required: true },
    predictedValue: { type: Number, required: true },
    confidenceLow: Number,
    confidenceHigh: Number,
    modelName: { type: String, required: true },
    modelMetrics: {
      mae: { type: Number, required: true },
      rmse: { type: Number, required: true },
      r2: { type: Number, required: true },
    },
    actualValue: Number,
  },
  { timestamps: false }
);

PredictionSchema.index({ building: 1, resource: 1, targetTimestamp: -1 });

export default model<IPrediction>('Prediction', PredictionSchema);
