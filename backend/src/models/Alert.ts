import { Schema, model, Document, Types } from 'mongoose';

export type AlertLevel = 'info' | 'warning' | 'critical';

export interface IAlert extends Document {
  _id: Types.ObjectId;
  building?: Types.ObjectId;
  level: AlertLevel;
  message: string;
  sourceType: 'anomaly' | 'threshold' | 'system';
  sourceId?: Types.ObjectId; // e.g. the Anomaly._id that triggered this
  isRead: boolean;
  createdAt: Date;
}

const AlertSchema = new Schema<IAlert>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building' },
    level: { type: String, enum: ['info', 'warning', 'critical'], required: true },
    message: { type: String, required: true },
    sourceType: { type: String, enum: ['anomaly', 'threshold', 'system'], required: true },
    sourceId: { type: Schema.Types.ObjectId },
    isRead: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

AlertSchema.index({ isRead: 1, createdAt: -1 });

export default model<IAlert>('Alert', AlertSchema);
