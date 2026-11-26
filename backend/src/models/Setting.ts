import { Schema, model, Document, Types } from 'mongoose';

/** Generic key/value store for runtime configuration (e.g. alert thresholds). */
export interface ISetting extends Document {
  _id: Types.ObjectId;
  key: string;
  value: unknown;
  updatedBy?: Types.ObjectId;
  updatedAt: Date;
}

const SettingSchema = new Schema<ISetting>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    value: { type: Schema.Types.Mixed, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export default model<ISetting>('Setting', SettingSchema);
