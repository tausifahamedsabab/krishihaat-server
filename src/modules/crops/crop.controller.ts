import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { parsePagination } from "../orders/order.service.js";
import {
  createCrop,
  deleteCrop,
  getPublicCropById,
  listAdminCrops,
  listPublicCrops,
  setCropActive,
  updateCrop,
} from "./crop.service.js";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export async function listPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit } = parsePagination(req.query.page, req.query.limit, 50);
    const result = await listPublicCrops({
      page,
      limit,
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
    });
    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function getPublicCrop(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const crop = await getPublicCropById(req.params.id);
    if (!crop) throw new HttpError(404, "Crop not found.");
    res.status(200).json({ success: true, data: crop });
  } catch (error) {
    next(error);
  }
}

export async function listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const isActive =
      req.query.isActive === "true" ? true : req.query.isActive === "false" ? false : undefined;
    const result = await listAdminCrops({
      page,
      limit,
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
      isActive,
    });
    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function create(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const crop = await createCrop(asRecord(req.body));
    res.status(201).json({ success: true, message: "Crop created", data: crop });
  } catch (error) {
    next(error);
  }
}

export async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const crop = await updateCrop(req.params.id, asRecord(req.body));
    res.status(200).json({ success: true, message: "Crop updated", data: crop });
  } catch (error) {
    next(error);
  }
}

export async function updateStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { isActive } = asRecord(req.body);
    if (typeof isActive !== "boolean") {
      throw new HttpError(400, "Field \"isActive\" must be a boolean.");
    }
    const crop = await setCropActive(req.params.id, isActive);
    res.status(200).json({
      success: true,
      message: isActive ? "Crop activated" : "Crop deactivated",
      data: crop,
    });
  } catch (error) {
    next(error);
  }
}

export async function remove(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await deleteCrop(req.params.id);
    res.status(200).json({ success: true, message: "Crop deleted" });
  } catch (error) {
    next(error);
  }
}
