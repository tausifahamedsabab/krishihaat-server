import mongoose, { Schema } from "mongoose";

export const CROP_CATEGORIES = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
] as const;

export type CropCategory = (typeof CROP_CATEGORIES)[number];

export interface CropDocumentFields {
  name: string;
  nameLower: string;
  category: string;
  description?: string | null;
  image?: string | null;
  season?: string | null;
  isActive: boolean;
}

const cropSchema = new Schema<CropDocumentFields>(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameLower: { type: String, required: true, unique: true },
    category: { type: String, required: true, enum: CROP_CATEGORIES },
    description: { type: String, default: undefined, maxlength: 1000 },
    image: { type: String, default: undefined },
    season: { type: String, trim: true, maxlength: 60, default: undefined },
    isActive: { type: Boolean, required: true, default: true, index: true },
  },
  { timestamps: true },
);

cropSchema.index({ category: 1, name: 1 });

export const CropModel =
  mongoose.models.Crop ?? mongoose.model<CropDocumentFields>("Crop", cropSchema);

export function normalizeCropName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}
