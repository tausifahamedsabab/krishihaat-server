import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { parsePagination } from "../orders/order.service.js";
import {
  addBatchStock,
  createBatchForOperator,
  deleteOwnBatch,
  getOperatorStats,
  getOwnBatch,
  getAdminBatchById,
  getPublicBatchById,
  listAdminBatches,
  listBatchOrders,
  listOwnBatches,
  listPublicBatches,
  parseBatchStatus,
  parseCreateBatchInput,
  transitionBatchStatus,
  updateOwnBatch,
} from "./batch.service.js";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function requireUser(req: Request) {
  if (!req.user) throw new HttpError(401, "Unauthorized");
  return req.user;
}

export async function listPublic(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit } = parsePagination(req.query.page, req.query.limit, 9);
    const search =
      typeof req.query.search === "string"
        ? req.query.search
        : typeof req.query.q === "string"
          ? req.query.q
          : undefined;
    const result = await listPublicBatches({
      q: search,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
      district: typeof req.query.district === "string" ? req.query.district : undefined,
      status: typeof req.query.status === "string" ? req.query.status : undefined,
      crop: typeof req.query.crop === "string" ? req.query.crop : undefined,
      cropId: typeof req.query.cropId === "string" ? req.query.cropId : undefined,
      sort: typeof req.query.sort === "string" ? req.query.sort : undefined,
      inStock: req.query.inStock === "true",
      page,
      limit,
    });
    // PDF API contract: { batches, total, page, totalPages }.
    res.status(200).json({
      batches: result.data,
      total: result.pagination.total,
      page: result.pagination.page,
      totalPages: result.pagination.totalPages,
    });
  } catch (error) {
    next(error);
  }
}

export async function getPublicBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const batch = await getPublicBatchById(req.params.id);
    if (!batch) throw new HttpError(404, "Harvest batch not found.");
    res.status(200).json({ success: true, data: batch });
  } catch (error) {
    next(error);
  }
}

export async function getStats(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const stats = await getOperatorStats(user.id);
    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    next(error);
  }
}

export async function listMine(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const result = await listOwnBatches(user.id, {
      page,
      limit,
      status: typeof req.query.status === "string" ? req.query.status : undefined,
      q: typeof req.query.q === "string" ? req.query.q : undefined,
    });
    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function getMine(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const batch = await getOwnBatch(user.id, req.params.id);
    if (!batch) throw new HttpError(404, "Batch not found.");
    res.status(200).json({ success: true, data: batch });
  } catch (error) {
    next(error);
  }
}

export async function createBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const input = parseCreateBatchInput(asRecord(req.body));
    const batch = await createBatchForOperator(
      { id: user.id, farmName: user.farmName, name: user.name, email: user.email },
      input,
    );
    res.status(201).json({ success: true, message: "Harvest batch created", data: batch });
  } catch (error) {
    next(error);
  }
}

export async function updateBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const batch = await updateOwnBatch(user.id, req.params.id, asRecord(req.body));
    res.status(200).json({ success: true, message: "Batch updated", data: batch });
  } catch (error) {
    next(error);
  }
}

export async function addStockArrival(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const result = await addBatchStock(
      { userId: user.id, role: user.role },
      req.params.id,
      asRecord(req.body).quantityKg,
    );
    res.status(201).json({
      success: true,
      message: "Stock added",
      data: result.batch,
      preorderAllocation: result.allocation,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateBatchStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const targetStatus = parseBatchStatus(asRecord(req.body).status);
    const batch = await transitionBatchStatus(req.params.id, targetStatus, user.id);
    res.status(200).json({ success: true, message: `Batch is now ${targetStatus}`, data: batch });
  } catch (error) {
    next(error);
  }
}

export async function removeBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    await deleteOwnBatch(user.id, req.params.id);
    res.status(200).json({ success: true, message: "Batch deleted" });
  } catch (error) {
    next(error);
  }
}

export async function listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const result = await listAdminBatches({
      page,
      limit,
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      category: typeof req.query.category === "string" ? req.query.category : undefined,
      district: typeof req.query.district === "string" ? req.query.district : undefined,
      status: typeof req.query.status === "string" ? req.query.status : undefined,
      cropId: typeof req.query.cropId === "string" ? req.query.cropId : undefined,
    });
    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function getAdminBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const batch = await getAdminBatchById(req.params.id);
    if (!batch) throw new HttpError(404, "Batch not found.");
    res.status(200).json({ success: true, data: batch });
  } catch (error) {
    next(error);
  }
}

export async function updateAdminBatchStatus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const targetStatus = parseBatchStatus(asRecord(req.body).status);
    const batch = await transitionBatchStatus(req.params.id, targetStatus);
    res.status(200).json({ success: true, message: `Batch is now ${targetStatus}`, data: batch });
  } catch (error) {
    next(error);
  }
}

export async function getBatchOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = requireUser(req);
    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const result = await listBatchOrders(user.id, req.params.id, { page, limit });
    res.status(200).json({
      success: true,
      data: result.data,
      batch: result.batch,
      summary: result.summary,
      pagination: result.pagination,
    });
  } catch (error) {
    next(error);
  }
}
