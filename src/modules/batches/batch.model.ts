import mongoose, { Schema } from "mongoose";

export const BATCH_STATUSES = ["open", "dispatched", "delivered", "cancelled"] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

/**
 * Statuses in which a batch may still accept stock arrivals (extra feature)
 * or be edited. New orders are only accepted while the batch is "open".
 */
export const BATCH_ORDERABLE_STATUSES = ["open", "dispatched"] as const;

export const BATCH_LISTING_TYPES = ["ready", "upcoming"] as const;

export type BatchListingType = (typeof BATCH_LISTING_TYPES)[number];

export interface BatchDocumentFields {
  cropId: mongoose.Types.ObjectId;
  cropName: string;
  category: string;
  title: string;
  description?: string | null;
  image?: string | null;
  district: string;
  harvestDate: Date;
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  totalKg: number;
  availableKg: number;
  status: BatchStatus;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
  updatedAt: Date;
  // Extras (not required by the assignment PDF).
  operator: mongoose.Types.ObjectId;
  farmVerified: boolean;
  listingType: BatchListingType;
}

const batchSchema = new Schema<BatchDocumentFields>(
  {
    cropId: { type: Schema.Types.ObjectId, ref: "Crop", required: true, index: true },
    cropName: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, default: undefined },
    image: { type: String, default: undefined },
    district: { type: String, required: true, trim: true },
    harvestDate: { type: Date, required: true },
    pricePerKg: { type: Number, required: true, min: 0 },
    deliveryCharge: { type: Number, required: true, default: 0, min: 0 },
    minOrderKg: { type: Number, required: true, default: 1, min: 1 },
    totalKg: { type: Number, required: true, min: 0 },
    // Invariant availableKg <= totalKg is enforced by conditional atomic
    // updates in the batch/order services (never by client input).
    availableKg: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: BATCH_STATUSES,
      required: true,
      default: "open",
      index: true,
    },
    operatorName: { type: String, required: true, trim: true },
    operatorEmail: { type: String, required: true, trim: true, lowercase: true },
    farmName: { type: String, required: true, trim: true },

    // Extras: ownership reference used by authorization checks, and the
    // legacy listing classification kept for compatibility.
    operator: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    farmVerified: { type: Boolean, required: true, default: false },
    // Legacy batches without this field are treated as "upcoming".
    listingType: { type: String, enum: BATCH_LISTING_TYPES, default: "upcoming" },
  },
  { timestamps: true },
);

batchSchema.index({ status: 1, harvestDate: 1 });
batchSchema.index({ district: 1, harvestDate: 1 });

export const BatchModel =
  mongoose.models.Batch ?? mongoose.model<BatchDocumentFields>("Batch", batchSchema);
