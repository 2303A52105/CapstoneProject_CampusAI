import { Schema, model, Document, Types } from 'mongoose';

export type RecommendationPriority = 'low' | 'medium' | 'high';
export type RecommendationStatus = 'pending' | 'accepted' | 'dismissed' | 'implemented';
export type ImplementationDifficulty = 'easy' | 'moderate' | 'hard';

export interface IRecommendation extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  sourceAnomaly?: Types.ObjectId;
  title: string;
  reason: string;
  priority: RecommendationPriority;
  estimatedEnergySavingKwhPerDay: number;
  estimatedCostSavingInrPerDay: number;
  estimatedMonthlySavingInr: number;
  estimatedCo2ReductionKgPerMonth: number;
  implementationDifficulty: ImplementationDifficulty;
  confidenceScore: number; // 0-1
  status: RecommendationStatus;
  generatedAt: Date;
}

const RecommendationSchema = new Schema<IRecommendation>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    sourceAnomaly: { type: Schema.Types.ObjectId, ref: 'Anomaly' },
    title: { type: String, required: true },
    reason: { type: String, required: true },
    priority: { type: String, enum: ['low', 'medium', 'high'], required: true },
    estimatedEnergySavingKwhPerDay: { type: Number, required: true, min: 0 },
    estimatedCostSavingInrPerDay: { type: Number, required: true, min: 0 },
    estimatedMonthlySavingInr: { type: Number, required: true, min: 0 },
    estimatedCo2ReductionKgPerMonth: { type: Number, required: true, min: 0 },
    implementationDifficulty: { type: String, enum: ['easy', 'moderate', 'hard'], required: true },
    confidenceScore: { type: Number, required: true, min: 0, max: 1 },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'dismissed', 'implemented'],
      default: 'pending',
    },
    generatedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

RecommendationSchema.index({ building: 1, status: 1 });
RecommendationSchema.index({ priority: 1, generatedAt: -1 });

export default model<IRecommendation>('Recommendation', RecommendationSchema);
