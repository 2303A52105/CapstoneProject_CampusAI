import { Schema, model, Document, Types } from 'mongoose';

/**
 * High-volume time-series collection. At ~50 sensors emitting every 5s this
 * is the single largest collection in the system (~750k docs/day). Raw
 * readings are TTL-expired after 7 days. A scheduled job pre-aggregates
 * readings older than 6 days into EnergyConsumption / WaterConsumption
 * hourly rollups, leaving a 1-day safety margin before the TTL deletes them
 * (avoids a race between the rollup job and MongoDB's TTL reaper).
 *
 * Do NOT add unbounded arrays or large nested objects here — keep documents
 * small and flat so the (sensor, timestamp) index stays efficient.
 */
export interface ISensorReading extends Document {
  _id: Types.ObjectId;
  sensor: Types.ObjectId;
  building: Types.ObjectId;
  timestamp: Date;
  value: number; // primary reading in the sensor's unit
  // Optional secondary channels populated depending on sensor category
  voltage?: number;
  current?: number;
  powerFactor?: number;
  occupancyCount?: number;
  setpointTemp?: number;
  isOn?: boolean;
}

const SensorReadingSchema = new Schema<ISensorReading>({
  sensor: { type: Schema.Types.ObjectId, ref: 'Sensor', required: true },
  building: { type: Schema.Types.ObjectId, ref: 'Building', required: true },
  timestamp: { type: Date, required: true, default: Date.now },
  value: { type: Number, required: true },
  voltage: Number,
  current: Number,
  powerFactor: Number,
  occupancyCount: Number,
  setpointTemp: Number,
  isOn: Boolean,
});

// Primary query pattern: "readings for sensor X between t1 and t2"
SensorReadingSchema.index({ sensor: 1, timestamp: -1 });
// Secondary pattern: "all readings for building Y in a time window"
SensorReadingSchema.index({ building: 1, timestamp: -1 });
// TTL: auto-delete raw readings 7 days (168h) after insertion.
// The rollup job processes readings older than 6 days (144h), so it always
// completes at least 1 day before TTL deletion — see docs/ARCHITECTURE.md.
SensorReadingSchema.index({ timestamp: 1 }, { expireAfterSeconds: 60 * 60 * 168 });

export default model<ISensorReading>('SensorReading', SensorReadingSchema);
