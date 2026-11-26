import { Schema, model, Document, Types } from 'mongoose';

export type RoomType =
  | 'classroom'
  | 'lab'
  | 'office'
  | 'hostel_room'
  | 'common_area'
  | 'server_room'
  | 'library_hall'
  | 'kitchen';

export interface IRoom extends Document {
  _id: Types.ObjectId;
  building: Types.ObjectId;
  name: string;
  floor: number;
  type: RoomType;
  areaSqm: number;
  maxCapacity: number;
  currentOccupancy: number;
  createdAt: Date;
  updatedAt: Date;
}

const RoomSchema = new Schema<IRoom>(
  {
    building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
    name: { type: String, required: true, trim: true },
    floor: { type: Number, default: 0 },
    type: {
      type: String,
      enum: [
        'classroom',
        'lab',
        'office',
        'hostel_room',
        'common_area',
        'server_room',
        'library_hall',
        'kitchen',
      ],
      required: true,
    },
    areaSqm: { type: Number, required: true, min: 0 },
    maxCapacity: { type: Number, required: true, min: 0 },
    currentOccupancy: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

RoomSchema.index({ building: 1 });

export default model<IRoom>('Room', RoomSchema);
