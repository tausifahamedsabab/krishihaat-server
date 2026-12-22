import mongoose, { Schema } from "mongoose";

export const BATCH_STATUSES = ["Open", "Dispatched", "Delivered", "Cancelled"] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

/**
 * Statuses in which a batch may still accept new orders or stock arrivals.
 * Delivered and Cancelled are terminal for new orders.
 */
export const BATCH_ORDERABLE_STATUSES = ["Open", "Dispatched"] as const;

export const BATCH_LISTING_TYPES = ["ready", "upcoming"] as const;

export type BatchListingType = (typeof BATCH_LISTING_TYPES)[number];

export interface BatchDocumentFields {
  title: string;
  crop: mongoose.Types.ObjectId;
  cropName: string;
  category: string;
  operator: mongoose.Types.ObjectId;
  farmName: string;
  farmVerified: boolean;
  district: string;
  harvestDate: Date;
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  totalKg: number;
  availableKg: number;
  status: BatchStatus;
  listingType: BatchListingType;
  imageUrl?: string | null;
  description?: string | null;
}

const batchSchema = new Schema<BatchDocumentFields>(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    crop: { type: Schema.Types.ObjectId, ref: "Crop", required: true, index: true },
    cropName: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    operator: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    farmName: { type: String, required: true, trim: true },
    farmVerified: { type: Boolean, required: true, default: false },
    district: { type: String, required: true, trim: true },
    harvestDate: { type: Date, required: true },
    pricePerKg: { type: Number, required: true, min: 0 },
    deliveryCharge: { type: Number, required: true, default: 0, min: 0 },
    minOrderKg: { type: Number, required: true, default: 1, min: 1 },
    totalKg: { type: Number, required: true, min: 0 },
    // Invariant availableKg <= totalKg is enforced by conditional atomic
    // updates in the batch/order services (never by client input).
    availableKg: { type: Number, required: true, min: 0 },
    status: { type: String, enum: BATCH_STATUSES, required: true, default: "Open", index: true },
    // Legacy batches without this field are treated as "upcoming"
    // (the schema default also covers newly created documents).
    listingType: { type: String, enum: BATCH_LISTING_TYPES, default: "upcoming" },
    imageUrl: { type: String, default: undefined },
    description: { type: String, default: undefined },
  },
  { timestamps: true },
);

batchSchema.index({ status: 1, harvestDate: 1 });
batchSchema.index({ district: 1, harvestDate: 1 });

export const BatchModel =
  mongoose.models.Batch ?? mongoose.model<BatchDocumentFields>("Batch", batchSchema);
