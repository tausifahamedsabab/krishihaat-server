import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { parsePagination } from "../orders/order.service.js";
import { BatchModel } from "../batches/batch.model.js";
import { CROP_CATEGORIES, CropModel, normalizeCropName, type CropDocumentFields } from "./crop.model.js";

export { parsePagination };

export interface CropLean extends CropDocumentFields {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function serializeCrop(crop: CropLean) {
  return {
    id: String(crop._id),
    name: crop.name,
    category: crop.category,
    description: crop.description ?? null,
    image: crop.image ?? null,
    season: crop.season ?? null,
    isActive: crop.isActive,
    createdAt: crop.createdAt,
    updatedAt: crop.updatedAt,
  };
}

function requiredString(body: Record<string, unknown>, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `Field "${field}" is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new HttpError(400, `Field "${field}" is too long.`);
  }
  return trimmed;
}

function optionalString(body: Record<string, unknown>, field: string, maxLength: number): string | undefined {
  const value = body[field];
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(400, `Field "${field}" must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new HttpError(400, `Field "${field}" is too long.`);
  }
  return trimmed;
}

function validateImageUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!/^https?:\/\//i.test(value) && !value.startsWith("/")) {
    throw new HttpError(400, "Image URL must be an http(s) URL or a site-relative path.");
  }
  return value;
}

export function parseCropInput(body: Record<string, unknown>, partial = false) {
  const input: Partial<Pick<CropDocumentFields, "name" | "category" | "description" | "image" | "season">> = {};

  if (!partial || body.name !== undefined) {
    input.name = requiredString(body, "name", 80);
  }
  if (!partial || body.category !== undefined) {
    const category = requiredString(body, "category", 40);
    if (!(CROP_CATEGORIES as readonly string[]).includes(category)) {
      throw new HttpError(400, `Category must be one of: ${CROP_CATEGORIES.join(", ")}.`);
    }
    input.category = category;
  }
  const description = optionalString(body, "description", 1000);
  if (description !== undefined || !partial) input.description = description ?? null;
  const image = validateImageUrl(optionalString(body, "image", 500));
  if (image !== undefined || !partial) input.image = image ?? null;
  const season = optionalString(body, "season", 60);
  if (season !== undefined || !partial) input.season = season ?? null;

  return input;
}

async function assertCropNameAvailable(nameLower: string, excludeId?: string): Promise<void> {
  const filter: Record<string, unknown> = { nameLower };
  if (excludeId) filter._id = { $ne: excludeId };
  const existing = await CropModel.findOne(filter).select("_id").lean();
  if (existing) {
    throw new HttpError(409, "A crop with this name already exists.");
  }
}

export async function createCrop(body: Record<string, unknown>) {
  const input = parseCropInput(body);
  const name = input.name as string;
  await assertCropNameAvailable(normalizeCropName(name));

  const created = await CropModel.create({
    name,
    nameLower: normalizeCropName(name),
    category: input.category,
    description: input.description ?? undefined,
    image: input.image ?? undefined,
    season: input.season ?? undefined,
    isActive: true,
  });

  return serializeCrop(created.toObject() as CropLean);
}

export async function listPublicCrops(options: { page: number; limit: number; q?: string; category?: string }) {
  const filter: Record<string, unknown> = { isActive: true };
  if (options.category) filter.category = options.category;
  if (options.q) filter.name = { $regex: escapeRegExp(options.q), $options: "i" };

  const skip = (options.page - 1) * options.limit;
  const [total, crops] = await Promise.all([
    CropModel.countDocuments(filter),
    CropModel.find(filter).sort({ name: 1 }).skip(skip).limit(options.limit).lean(),
  ]);

  return {
    data: (crops as unknown as CropLean[]).map(serializeCrop),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function listAdminCrops(options: {
  page: number;
  limit: number;
  q?: string;
  category?: string;
  isActive?: boolean;
}) {
  const filter: Record<string, unknown> = {};
  if (options.category) filter.category = options.category;
  if (options.isActive !== undefined) filter.isActive = options.isActive;
  if (options.q) filter.name = { $regex: escapeRegExp(options.q), $options: "i" };

  const skip = (options.page - 1) * options.limit;
  const [total, crops] = await Promise.all([
    CropModel.countDocuments(filter),
    CropModel.find(filter).sort({ name: 1 }).skip(skip).limit(options.limit).lean(),
  ]);

  return {
    data: (crops as unknown as CropLean[]).map(serializeCrop),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getPublicCropById(id: string) {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  const crop = (await CropModel.findOne({ _id: id, isActive: true }).lean()) as CropLean | null;
  return crop ? serializeCrop(crop) : null;
}

export async function updateCrop(id: string, body: Record<string, unknown>) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new HttpError(404, "Crop not found.");
  }

  const input = parseCropInput(body, true);
  const updates: Record<string, unknown> = { ...input };

  if (input.name) {
    await assertCropNameAvailable(normalizeCropName(input.name), id);
    updates.nameLower = normalizeCropName(input.name);
  }

  const updated = (await CropModel.findByIdAndUpdate(id, { $set: updates }, {
    returnDocument: "after",
  }).lean()) as CropLean | null;

  if (!updated) {
    throw new HttpError(404, "Crop not found.");
  }
  return serializeCrop(updated);
}

export async function setCropActive(id: string, isActive: boolean) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new HttpError(404, "Crop not found.");
  }
  const updated = (await CropModel.findByIdAndUpdate(
    id,
    { $set: { isActive } },
    { returnDocument: "after" },
  ).lean()) as CropLean | null;

  if (!updated) {
    throw new HttpError(404, "Crop not found.");
  }
  return serializeCrop(updated);
}

export async function deleteCrop(id: string) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new HttpError(404, "Crop not found.");
  }

  const referenced = await BatchModel.exists({ cropId: id });
  if (referenced) {
    throw new HttpError(409, "This crop is referenced by harvest batches. Deactivate it instead of deleting.");
  }

  const deleted = await CropModel.findByIdAndDelete(id).lean();
  if (!deleted) {
    throw new HttpError(404, "Crop not found.");
  }
  return true;
}
