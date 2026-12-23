import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { CropModel } from "../crops/crop.model.js";
import { escapeRegExp } from "../crops/crop.service.js";
import { OrderModel, PAID_ORDER_STATUSES, type OrderType, type PreorderState } from "../orders/order.model.js";
import { processPreorderAllocations } from "../orders/preorder.service.js";
import { PaymentModel } from "../payments/payment.model.js";
import type { UserRole } from "../users/user.types.js";
import {
  BATCH_LISTING_TYPES,
  BATCH_ORDERABLE_STATUSES,
  BATCH_STATUSES,
  BatchModel,
  type BatchDocumentFields,
  type BatchListingType,
  type BatchStatus,
} from "./batch.model.js";

export { escapeRegExp };

interface BatchLean extends BatchDocumentFields {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

interface PopulatedCropLean {
  _id: Types.ObjectId;
  name: string;
  category: string;
  isActive: boolean;
}

export function serializeBatch(batch: BatchLean) {
  const cropValue = batch.cropId as unknown as PopulatedCropLean | Types.ObjectId;
  const populatedCrop =
    cropValue && typeof cropValue === "object" && "_id" in cropValue
      ? (cropValue as PopulatedCropLean)
      : null;

  return {
    id: String(batch._id),
    title: batch.title,
    crop: populatedCrop
      ? { id: String(populatedCrop._id), name: populatedCrop.name }
      : { id: String(cropValue), name: batch.cropName },
    cropName: batch.cropName,
    category: batch.category,
    district: batch.district,
    harvestDate: batch.harvestDate,
    pricePerKg: batch.pricePerKg,
    deliveryCharge: batch.deliveryCharge,
    minOrderKg: batch.minOrderKg,
    totalKg: batch.totalKg,
    availableKg: batch.availableKg,
    soldKg: Math.max(0, batch.totalKg - batch.availableKg),
    status: batch.status,
    // Legacy batches without listingType are interpreted as "upcoming".
    listingType: batch.listingType ?? "upcoming",
    farmName: batch.farmName,
    operatorName: batch.operatorName ?? null,
    farmVerified: batch.farmVerified,
    image: batch.image ?? null,
    description: batch.description ?? null,
    operatorId: String(
      batch.operator && typeof batch.operator === "object" && "_id" in batch.operator
        ? (batch.operator as unknown as { _id: Types.ObjectId })._id
        : batch.operator,
    ),
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
  };
}

const CROP_POPULATE_FIELDS = "name category isActive";

function requiredString(body: Record<string, unknown>, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `Field "${field}" is required.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new HttpError(400, `Field "${field}" is too long.`);
  return trimmed;
}

function optionalString(body: Record<string, unknown>, field: string, maxLength: number): string | undefined {
  const value = body[field];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new HttpError(400, `Field "${field}" must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new HttpError(400, `Field "${field}" is too long.`);
  if (!trimmed) return undefined;
  return trimmed;
}

function parsePositiveNumber(body: Record<string, unknown>, field: string): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new HttpError(400, `Field "${field}" must be a positive number.`);
  }
  return value;
}

function parseWholeKg(body: Record<string, unknown>, field: string): number {
  const value = parsePositiveNumber(body, field);
  if (!Number.isInteger(value)) {
    throw new HttpError(400, `Field "${field}" must be a whole number of kilograms.`);
  }
  return value;
}

function startOfTodayUtc(): number {
  return Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
}

function parseHarvestDateValue(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, "Harvest date must be a valid date.");
  }
  return date;
}

function assertHarvestDateMatchesListing(date: Date, listingType: BatchListingType): void {
  const startOfToday = startOfTodayUtc();
  const harvestDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (listingType === "ready") {
    // "ready" batches may be harvested today or already in the past,
    // so a harvest date in the future is rejected.
    if (harvestDay > startOfToday) {
      throw new HttpError(400, "Ready batches may use today's or a past harvest date.");
    }
  } else if (harvestDay <= startOfToday) {
    // "upcoming" batches must be strictly in the future.
    throw new HttpError(400, "Upcoming batches require a harvest date strictly in the future.");
  }
}

export function parseBatchListingType(value: unknown): BatchListingType {
  if (value === undefined) {
    throw new HttpError(400, 'Field "listingType" is required.');
  }
  if (typeof value !== "string" || !(BATCH_LISTING_TYPES as readonly string[]).includes(value)) {
    throw new HttpError(400, `Field "listingType" must be one of: ${BATCH_LISTING_TYPES.join(", ")}.`);
  }
  return value as BatchListingType;
}

function parseHarvestDate(value: unknown, listingType: BatchListingType): Date {
  const date = parseHarvestDateValue(value);
  assertHarvestDateMatchesListing(date, listingType);
  return date;
}

function validateImageUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!/^https?:\/\//i.test(value) && !value.startsWith("/")) {
    throw new HttpError(400, "Image URL must be an http(s) URL or a site-relative path.");
  }
  return value;
}

export interface CreateBatchInput {
  cropId: string;
  title: string;
  description?: string;
  district: string;
  harvestDate: Date;
  totalKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  image?: string;
  listingType: BatchListingType;
}

export function parseCreateBatchInput(body: Record<string, unknown>): CreateBatchInput {
  const cropId = requiredString(body, "cropId", 40);
  if (!mongoose.Types.ObjectId.isValid(cropId)) {
    throw new HttpError(400, "cropId must be a valid crop identifier.");
  }

  const deliveryCharge = body.deliveryCharge === undefined ? 0 : body.deliveryCharge;
  if (typeof deliveryCharge !== "number" || !Number.isFinite(deliveryCharge) || deliveryCharge < 0) {
    throw new HttpError(400, "Delivery charge must be zero or greater.");
  }

  const listingType = parseBatchListingType(body.listingType);

  const input: CreateBatchInput = {
    cropId,
    title: requiredString(body, "title", 160),
    description: optionalString(body, "description", 2000),
    district: requiredString(body, "district", 80),
    harvestDate: parseHarvestDate(body.harvestDate, listingType),
    totalKg: parseWholeKg(body, "totalKg"),
    pricePerKg: parsePositiveNumber(body, "pricePerKg"),
    minOrderKg: parseWholeKg(body, "minOrderKg"),
    deliveryCharge,
    image: validateImageUrl(optionalString(body, "image", 500)),
    listingType,
  };

  if (input.minOrderKg > input.totalKg) {
    throw new HttpError(400, "Minimum order quantity cannot exceed total quantity.");
  }

  return input;
}

export async function createBatchForOperator(
  operator: { id: string; farmName: string | null; name: string; email: string },
  input: CreateBatchInput,
) {
  const crop = (await CropModel.findById(input.cropId).lean()) as {
    _id: Types.ObjectId;
    name: string;
    category: string;
    isActive: boolean;
  } | null;

  if (!crop) {
    throw new HttpError(404, "Crop not found.");
  }
  if (!crop.isActive) {
    throw new HttpError(422, "This crop is inactive and cannot be used for a new batch.");
  }

  const created = await BatchModel.create({
    title: input.title,
    cropId: crop._id,
    cropName: crop.name,
    category: crop.category,
    operator: operator.id,
    operatorName: operator.name,
    operatorEmail: operator.email,
    farmName: operator.farmName ?? operator.name,
    farmVerified: true,
    district: input.district,
    harvestDate: input.harvestDate,
    pricePerKg: input.pricePerKg,
    deliveryCharge: input.deliveryCharge,
    minOrderKg: input.minOrderKg,
    totalKg: input.totalKg,
    availableKg: input.totalKg,
    status: "open",
    listingType: input.listingType,
    image: input.image,
    description: input.description,
  });

  return serializeBatch(created.toObject() as BatchLean);
}

async function findOwnBatchLean(operatorId: string, batchId: string): Promise<BatchLean | null> {
  if (!mongoose.Types.ObjectId.isValid(batchId)) return null;
  return (await BatchModel.findOne({ _id: batchId, operator: operatorId })
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as BatchLean | null;
}

export async function getOwnBatch(operatorId: string, batchId: string) {
  const batch = await findOwnBatchLean(operatorId, batchId);
  return batch ? serializeBatch(batch) : null;
}

export async function listOwnBatches(
  operatorId: string,
  options: { page: number; limit: number; status?: string; q?: string },
) {
  const filter: Record<string, unknown> = { operator: operatorId };

  if (options.status) {
    if (!(BATCH_STATUSES as readonly string[]).includes(options.status)) {
      throw new HttpError(400, `Status must be one of: ${BATCH_STATUSES.join(", ")}.`);
    }
    filter.status = options.status;
  }
  if (options.q) {
    filter.title = { $regex: escapeRegExp(options.q), $options: "i" };
  }

  const skip = (options.page - 1) * options.limit;
  const [total, batches] = await Promise.all([
    BatchModel.countDocuments(filter),
    BatchModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("cropId", CROP_POPULATE_FIELDS)
      .lean(),
  ]);

  return {
    data: (batches as unknown as BatchLean[]).map(serializeBatch),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function updateOwnBatch(
  operatorId: string,
  batchId: string,
  body: Record<string, unknown>,
) {
  const batch = await findOwnBatchLean(operatorId, batchId);
  if (!batch) {
    throw new HttpError(404, "Batch not found.");
  }
  if (batch.status !== "open") {
    throw new HttpError(409, "Only open batches can be edited.");
  }

  // Resolve the effective listing type: an update may change it. When the
  // classification actually changes and harvestDate is not being updated,
  // the batch's current harvest date must satisfy the new listing type.
  let listingType = batch.listingType ?? "upcoming";
  if (body.listingType !== undefined) {
    const nextListingType = parseBatchListingType(body.listingType);
    if (body.harvestDate === undefined && (batch.listingType ?? "upcoming") !== nextListingType) {
      assertHarvestDateMatchesListing(batch.harvestDate, nextListingType);
    }
    listingType = nextListingType;
  }

  const updates: Record<string, unknown> = {};
  if (body.title !== undefined) updates.title = requiredString(body, "title", 160);
  if (body.description !== undefined) updates.description = optionalString(body, "description", 2000) ?? null;
  if (body.district !== undefined) updates.district = requiredString(body, "district", 80);
  if (body.harvestDate !== undefined) updates.harvestDate = parseHarvestDate(body.harvestDate, listingType);
  if (body.listingType !== undefined) updates.listingType = listingType;
  if (body.pricePerKg !== undefined) updates.pricePerKg = parsePositiveNumber(body, "pricePerKg");
  if (body.deliveryCharge !== undefined) {
    const value = body.deliveryCharge;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new HttpError(400, "Delivery charge must be zero or greater.");
    }
    updates.deliveryCharge = value;
  }
  if (body.image !== undefined) {
    updates.image = validateImageUrl(optionalString(body, "image", 500)) ?? null;
  }
  if (body.totalKg !== undefined) updates.totalKg = parseWholeKg(body, "totalKg");
  if (body.minOrderKg !== undefined) updates.minOrderKg = parseWholeKg(body, "minOrderKg");

  if (body.cropId !== undefined) {
    const cropId = requiredString(body, "cropId", 40);
    if (!mongoose.Types.ObjectId.isValid(cropId)) {
      throw new HttpError(400, "cropId must be a valid crop identifier.");
    }
    const crop = (await CropModel.findById(cropId).lean()) as { _id: Types.ObjectId; name: string; category: string; isActive: boolean } | null;
    if (!crop) throw new HttpError(404, "Crop not found.");
    if (!crop.isActive) throw new HttpError(422, "This crop is inactive and cannot be used for a batch.");
    updates.cropId = crop._id;
    updates.cropName = crop.name;
    updates.category = crop.category;
  }

  const nextTotalKg = (updates.totalKg as number | undefined) ?? batch.totalKg;
  const nextMinOrderKg = (updates.minOrderKg as number | undefined) ?? batch.minOrderKg;
  const soldKg = Math.max(0, batch.totalKg - batch.availableKg);

  if (nextMinOrderKg > nextTotalKg) {
    throw new HttpError(422, "Minimum order quantity cannot exceed total quantity.");
  }
  if (nextTotalKg < soldKg) {
    throw new HttpError(422, `Total quantity cannot be reduced below the ${soldKg} kg already sold.`);
  }
  if (updates.totalKg !== undefined) {
    updates.availableKg = nextTotalKg - soldKg;
  }

  if (Object.keys(updates).length === 0) {
    throw new HttpError(400, "No editable fields were provided.");
  }

  // A quantity edit rewrites availableKg from the values read above, so it
  // is only applied when those values are still current - a concurrent sale
  // or reservation can never be overwritten.
  const filter: Record<string, unknown> = { _id: batchId, operator: operatorId, status: "open" };
  if (updates.totalKg !== undefined) {
    filter.totalKg = batch.totalKg;
    filter.availableKg = batch.availableKg;
  }

  const updated = (await BatchModel.findOneAndUpdate(
    filter,
    { $set: updates },
    { returnDocument: "after" },
  )
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as BatchLean | null;

  if (!updated) {
    throw new HttpError(409, "This batch can no longer be edited.");
  }

  // Increasing totalKg raises available stock: serve queued preorders with
  // the same allocation pass as stock arrivals. Decreases or unchanged
  // quantities never allocate.
  const stockIncreased =
    updates.availableKg !== undefined && (updates.availableKg as number) > batch.availableKg;
  if (stockIncreased) {
    await processPreorderAllocations(batchId);
  }

  return serializeBatch(updated);
}

export interface StockArrivalActor {
  userId: string;
  role: UserRole;
}

/**
 * Adds incoming stock to a batch and then serves queued preorders first.
 * The batch increment is a single atomic $inc on both totalKg and
 * availableKg, so existing stock and sold quantities are never lost.
 * Restricted to the batch's own operator or an admin.
 */
export async function addBatchStock(
  actor: StockArrivalActor,
  batchId: string,
  quantityKg: unknown,
) {
  if (!mongoose.Types.ObjectId.isValid(batchId)) {
    throw new HttpError(404, "Batch not found.");
  }
  if (typeof quantityKg !== "number" || !Number.isInteger(quantityKg) || quantityKg <= 0) {
    throw new HttpError(400, "Stock quantity must be a whole number of kilograms greater than zero.");
  }

  const batch = (await BatchModel.findById(batchId)
    .select("operator status")
    .lean()) as { operator: Types.ObjectId; status: BatchStatus } | null;
  if (!batch) {
    throw new HttpError(404, "Batch not found.");
  }
  if (actor.role !== "admin" && String(batch.operator) !== actor.userId) {
    throw new HttpError(403, "You can only add stock to your own batches.");
  }
  if (!(BATCH_ORDERABLE_STATUSES as readonly string[]).includes(batch.status)) {
    throw new HttpError(409, "Stock can only be added to open or dispatched batches.");
  }

  const updated = (await BatchModel.findOneAndUpdate(
    { _id: batchId, status: batch.status },
    { $inc: { totalKg: quantityKg, availableKg: quantityKg } },
    { returnDocument: "after" },
  )
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as BatchLean | null;

  if (!updated) {
    throw new HttpError(409, "The batch changed concurrently. Please retry.");
  }

  // Allocate the new stock to the FIFO preorder queue (and release any
  // expired allocations first). A failure here never loses the stock:
  // it stays on the batch as availableKg.
  const allocation = await processPreorderAllocations(batchId);

  return { batch: serializeBatch(updated), allocation };
}

export async function deleteOwnBatch(operatorId: string, batchId: string): Promise<void> {
  const batch = await findOwnBatchLean(operatorId, batchId);
  if (!batch) {
    throw new HttpError(404, "Batch not found.");
  }

  const blockingOrder = await OrderModel.exists({
    batchId: batch._id,
    status: { $in: ["pending", ...PAID_ORDER_STATUSES] },
  });
  if (blockingOrder) {
    throw new HttpError(409, "Batches with pending or paid orders cannot be deleted.");
  }

  const deleted = await BatchModel.findOneAndDelete({ _id: batchId, operator: operatorId }).lean();
  if (!deleted) {
    throw new HttpError(404, "Batch not found.");
  }
}

const ALLOWED_TRANSITIONS: Record<BatchStatus, BatchStatus[]> = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

export function parseBatchStatus(value: unknown): BatchStatus {
  if (typeof value !== "string" || !(BATCH_STATUSES as readonly string[]).includes(value)) {
    throw new HttpError(400, `Status must be one of: ${BATCH_STATUSES.join(", ")}.`);
  }
  return value as BatchStatus;
}

export function assertBatchTransition(current: BatchStatus, target: BatchStatus): void {
  if (!ALLOWED_TRANSITIONS[current].includes(target)) {
    throw new HttpError(409, `Batch cannot move from ${current} to ${target}.`);
  }
}

async function handleBatchCancellationEffects(batchId: Types.ObjectId): Promise<void> {
  await OrderModel.updateMany(
    { batchId, status: "pending" },
    { $set: { status: "cancelled" } },
  );

  const paidOrders = await OrderModel.find({ batchId, status: "confirmed" })
    .select("_id")
    .lean();
  const paidOrderIds = (paidOrders as unknown as { _id: Types.ObjectId }[]).map((order) => order._id);

  if (paidOrderIds.length > 0) {
    // PDF: confirmed orders become cancelled with paymentStatus refund_pending.
    // The VALID payment record is preserved for refund processing.
    await OrderModel.updateMany(
      { _id: { $in: paidOrderIds } },
      { $set: { status: "cancelled", paymentStatus: "refund_pending" } },
    );
  }
}

export async function transitionBatchStatus(
  batchId: string,
  targetStatus: BatchStatus,
  operatorId?: string,
) {
  if (!mongoose.Types.ObjectId.isValid(batchId)) {
    throw new HttpError(404, "Batch not found.");
  }

  const filter: Record<string, unknown> = { _id: batchId };
  if (operatorId) filter.operator = operatorId;

  const batch = (await BatchModel.findOne(filter).lean()) as BatchLean | null;
  if (!batch) {
    throw new HttpError(404, "Batch not found.");
  }

  assertBatchTransition(batch.status, targetStatus);

  const updated = (await BatchModel.findOneAndUpdate(
    { ...filter, status: batch.status },
    { $set: { status: targetStatus } },
    { returnDocument: "after" },
  )
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as BatchLean | null;

  if (!updated) {
    throw new HttpError(409, "Batch status was changed concurrently. Please refresh.");
  }

  if (targetStatus === "cancelled") {
    await handleBatchCancellationEffects(updated._id);
  } else if (targetStatus === "dispatched") {
    // PDF batch status table: every confirmed order follows the batch.
    await OrderModel.updateMany(
      { batchId: updated._id, status: "confirmed" },
      { $set: { status: "dispatched" } },
    );
  } else if (targetStatus === "delivered") {
    await OrderModel.updateMany(
      { batchId: updated._id, status: "dispatched" },
      { $set: { status: "delivered" } },
    );
  }

  return serializeBatch(updated);
}

interface OperatorOrderLean {
  _id: Types.ObjectId;
  user: { _id: Types.ObjectId; name: string; email: string; phone?: string | null } | Types.ObjectId;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: string;
  orderType?: OrderType;
  preorderState?: PreorderState;
  allocatedAt?: Date | null;
  allocationExpiresAt?: Date | null;
  buyerName?: string;
  buyerPhone?: string;
  deliveryAddress?: string;
  deliveryDistrict?: string;
  createdAt: Date;
  updatedAt: Date;
}

export async function listBatchOrders(
  operatorId: string,
  batchId: string,
  options: { page: number; limit: number },
) {
  const batch = await findOwnBatchLean(operatorId, batchId);
  if (!batch) {
    throw new HttpError(404, "Batch not found.");
  }

  const skip = (options.page - 1) * options.limit;
  const filter = { batchId: batch._id };
  const [total, orders, summaryRows] = await Promise.all([
    OrderModel.countDocuments(filter),
    OrderModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("user", "name email phone")
      .lean(),
    OrderModel.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalQuantityKg: { $sum: "$quantityKg" },
          pendingOrders: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
          paidOrders: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, 1, 0] } },
          paidRevenue: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$totalAmount", 0] } },
        },
      },
    ]),
  ]);

  const orderIds = (orders as unknown as OperatorOrderLean[]).map((order) => order._id);
  const payments =
    orderIds.length > 0
      ? ((await PaymentModel.find({ order: { $in: orderIds } })
          .select("order tranId amount currency status")
          .lean()) as unknown as {
          order: Types.ObjectId;
          tranId?: string | null;
          amount: number;
          currency: string;
          status: string;
        }[])
      : [];
  const paymentByOrderId = new Map(payments.map((payment) => [String(payment.order), payment]));

  const summary = summaryRows[0] as
    | { totalOrders: number; totalQuantityKg: number; pendingOrders: number; paidOrders: number; paidRevenue: number }
    | undefined;

  return {
    batch: serializeBatch(batch),
    summary: {
      totalOrders: summary?.totalOrders ?? 0,
      totalQuantityKg: summary?.totalQuantityKg ?? 0,
      pendingOrders: summary?.pendingOrders ?? 0,
      paidOrders: summary?.paidOrders ?? 0,
      paidRevenue: summary?.paidRevenue ?? 0,
    },
    data: (orders as unknown as OperatorOrderLean[]).map((order) => {
      const buyer = order.user as OperatorOrderLean["user"] & { name?: string; email?: string; phone?: string | null };
      const payment = paymentByOrderId.get(String(order._id));
      return {
        id: String(order._id),
        buyer: {
          id: String((buyer as { _id?: Types.ObjectId })._id ?? order.user),
          name: buyer.name ?? order.buyerName ?? "",
          email: buyer.email ?? null,
          phone: buyer.phone ?? order.buyerPhone ?? null,
        },
        quantityKg: order.quantityKg,
        pricePerKg: order.pricePerKg,
        deliveryCharge: order.deliveryCharge,
        totalAmount: order.totalAmount,
        status: order.status,
        // Legacy orders without a stored type are preorders.
        orderType: order.orderType ?? "preorder",
        buyerPhone: order.buyerPhone ?? null,
        deliveryAddress: order.deliveryAddress ?? null,
        deliveryDistrict: order.deliveryDistrict ?? null,
        // Stored preorder queue snapshot - never derived from current stock.
        preorderState: order.preorderState ?? null,
        allocatedAt: order.allocatedAt ?? null,
        allocationExpiresAt: order.allocationExpiresAt ?? null,
        paymentStatus: payment?.status ?? null,
        paymentTranId: payment?.tranId ?? null,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      };
    }),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getOperatorStats(operatorId: string) {
  const operatorObjectId = new mongoose.Types.ObjectId(operatorId);

  const [batchStats] = await BatchModel.aggregate([
    { $match: { operator: operatorObjectId } },
    {
      $group: {
        _id: null,
        totalBatches: { $sum: 1 },
        openBatches: {
          $sum: { $cond: [{ $and: [{ $eq: ["$status", "open"] }, { $gt: ["$availableKg", 0] }] }, 1, 0] },
        },
        soldOutBatches: {
          $sum: { $cond: [{ $and: [{ $eq: ["$status", "open"] }, { $eq: ["$availableKg", 0] }] }, 1, 0] },
        },
        dispatchedBatches: { $sum: { $cond: [{ $eq: ["$status", "dispatched"] }, 1, 0] } },
        deliveredBatches: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        cancelledBatches: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
      },
    },
  ]);

  const ownBatchIds = (await BatchModel.find({ operator: operatorObjectId })
    .select("_id")
    .lean()) as unknown as { _id: Types.ObjectId }[];

  const [orderStats] = await OrderModel.aggregate([
    { $match: { batch: { $in: ownBatchIds.map((batch) => batch._id) } } },
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        pendingOrders: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
        totalKgSold: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$quantityKg", 0] } },
        paidRevenue: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$totalAmount", 0] } },
      },
    },
  ]);

  // Revenue definition: sum of totals for orders in "paid" status only.
  // An order only reaches "paid" after a validated server-to-server payment,
  // so pending/failed/cancelled/refund_pending orders are excluded.
  const validatedRevenue = orderStats?.paidRevenue ?? 0;

  const recentBatches = (await BatchModel.find({ operator: operatorObjectId })
    .sort({ createdAt: -1 })
    .limit(5)
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as unknown as BatchLean[];

  return {
    totalBatches: batchStats?.totalBatches ?? 0,
    openBatches: batchStats?.openBatches ?? 0,
    soldOutBatches: batchStats?.soldOutBatches ?? 0,
    dispatchedBatches: batchStats?.dispatchedBatches ?? 0,
    deliveredBatches: batchStats?.deliveredBatches ?? 0,
    cancelledBatches: batchStats?.cancelledBatches ?? 0,
    totalOrders: orderStats?.totalOrders ?? 0,
    pendingOrders: orderStats?.pendingOrders ?? 0,
    totalKgSold: orderStats?.totalKgSold ?? 0,
    paidRevenue: orderStats?.paidRevenue ?? 0,
    validatedRevenue,
    recentBatches: recentBatches.map(serializeBatch),
  };
}

const PUBLIC_SORTS: Record<string, Record<string, 1 | -1>> = {
  "harvestDate:asc": { harvestDate: 1 },
  "harvestDate:desc": { harvestDate: -1 },
  "pricePerKg:asc": { pricePerKg: 1 },
  "pricePerKg:desc": { pricePerKg: -1 },
  "createdAt:desc": { createdAt: -1 },
};

export async function listPublicBatches(options: {
  q?: string;
  category?: string;
  district?: string;
  status?: string;
  crop?: string;
  cropId?: string;
  sort?: string;
  /** Only batches with positive available stock (home page featured lots). */
  inStock?: boolean;
  page: number;
  limit: number;
}) {
  const filter: Record<string, unknown> = {};

  if (options.status === "SoldOut") {
    filter.status = "open";
    filter.availableKg = 0;
  } else if (options.status) {
    if (!(BATCH_STATUSES as readonly string[]).includes(options.status)) {
      throw new HttpError(400, `Status must be one of: ${BATCH_STATUSES.join(", ")}, SoldOut.`);
    }
    filter.status = options.status;
  } else {
    filter.status = { $in: ["open", "dispatched"] };
  }

  if (options.inStock && options.status !== "SoldOut") {
    filter.availableKg = { $gt: 0 };
  }

  if (options.category) filter.category = options.category;
  if (options.district) filter.district = options.district;
  if (options.q) {
    const pattern = escapeRegExp(options.q);
    filter.$or = [
      { title: { $regex: pattern, $options: "i" } },
      { cropName: { $regex: pattern, $options: "i" } },
    ];
  }

  // Exact-crop filtering (footer product links): by cropId when it resolves
  // to a real crop, otherwise by anchored case-insensitive crop name.
  // Unknown ids/names safely yield an empty page, never an error.
  let cropClause: Record<string, unknown> | null = null;
  if (options.cropId) {
    if (!mongoose.Types.ObjectId.isValid(options.cropId)) {
      return {
        data: [],
        pagination: { page: options.page, limit: options.limit, total: 0, totalPages: 1 },
      };
    }
    const cropDoc = (await CropModel.findById(options.cropId)
      .select("name")
      .lean()) as { _id: Types.ObjectId; name: string } | null;
    if (!cropDoc) {
      return {
        data: [],
        pagination: { page: options.page, limit: options.limit, total: 0, totalPages: 1 },
      };
    }
    cropClause = {
      $or: [
        { cropId: cropDoc._id },
        { cropName: { $regex: `^${escapeRegExp(cropDoc.name)}$`, $options: "i" } },
      ],
    };
  } else if (options.crop?.trim()) {
    cropClause = {
      cropName: { $regex: `^${escapeRegExp(options.crop.trim())}$`, $options: "i" },
    };
  }

  let finalFilter: Record<string, unknown> = filter;
  if (cropClause) {
    const qOrClause = filter.$or as unknown[] | undefined;
    if (qOrClause) {
      const baseFilter = { ...filter };
      delete baseFilter.$or;
      finalFilter = { $and: [baseFilter, cropClause, { $or: qOrClause }] };
    } else {
      finalFilter = { ...filter, ...cropClause };
    }
  }

  const sort = PUBLIC_SORTS[options.sort ?? "harvestDate:asc"] ?? { harvestDate: 1 as const };
  const skip = (options.page - 1) * options.limit;

  const [total, batches] = await Promise.all([
    BatchModel.countDocuments(finalFilter),
    BatchModel.find(finalFilter)
      .sort(sort)
      .skip(skip)
      .limit(options.limit)
      .populate("cropId", CROP_POPULATE_FIELDS)
      .lean(),
  ]);

  return {
    data: (batches as unknown as BatchLean[]).map(serializeBatch),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getPublicBatchById(id: string) {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  const batch = (await BatchModel.findById(id)
    .populate("cropId", CROP_POPULATE_FIELDS)
    .lean()) as BatchLean | null;
  return batch ? serializeBatch(batch) : null;
}

interface BatchOrderSummaryRow {
  _id: Types.ObjectId;
  totalOrders: number;
  pendingOrders: number;
  paidOrders: number;
  paidRevenue: number;
}

async function getOrderSummariesByBatchId(batchIds: Types.ObjectId[]) {
  if (batchIds.length === 0) return new Map<string, BatchOrderSummaryRow>();

  const rows = (await OrderModel.aggregate([
    { $match: { batch: { $in: batchIds } } },
    {
      $group: {
        _id: "$batch",
        totalOrders: { $sum: 1 },
        pendingOrders: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
        paidOrders: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, 1, 0] } },
        paidRevenue: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$totalAmount", 0] } },
      },
    },
  ])) as BatchOrderSummaryRow[];

  return new Map(rows.map((row) => [String(row._id), row]));
}

function serializeBatchWithOperator(batch: BatchLean) {
  const operatorValue = batch.operator as unknown as
    | { _id: Types.ObjectId; name: string; email: string; farmName?: string | null; role: string; isVerified: boolean }
    | Types.ObjectId;
  const populatedOperator =
    operatorValue && typeof operatorValue === "object" && "_id" in operatorValue
      ? (operatorValue as { _id: Types.ObjectId; name: string; email: string; farmName?: string | null; role: string; isVerified: boolean })
      : null;

  return {
    ...serializeBatch(batch),
    operator: populatedOperator
      ? {
          id: String(populatedOperator._id),
          name: populatedOperator.name,
          email: populatedOperator.email,
          farmName: populatedOperator.farmName ?? null,
          role: populatedOperator.role,
          isVerified: populatedOperator.isVerified,
        }
      : { id: String(operatorValue) },
  };
}

export async function listAdminBatches(options: {
  page: number;
  limit: number;
  q?: string;
  category?: string;
  district?: string;
  status?: string;
  cropId?: string;
}) {
  const filter: Record<string, unknown> = {};

  if (options.status) {
    if (options.status === "SoldOut") {
      filter.status = "open";
      filter.availableKg = 0;
    } else if ((BATCH_STATUSES as readonly string[]).includes(options.status)) {
      filter.status = options.status;
    } else {
      throw new HttpError(400, `Status must be one of: ${BATCH_STATUSES.join(", ")}, SoldOut.`);
    }
  }
  if (options.category) filter.category = options.category;
  if (options.district) filter.district = options.district;
  if (options.cropId) {
    if (!mongoose.Types.ObjectId.isValid(options.cropId)) {
      throw new HttpError(400, "cropId must be a valid identifier.");
    }
    filter.cropId = options.cropId;
  }
  if (options.q) {
    const pattern = escapeRegExp(options.q);
    filter.$or = [
      { title: { $regex: pattern, $options: "i" } },
      { cropName: { $regex: pattern, $options: "i" } },
      { farmName: { $regex: pattern, $options: "i" } },
    ];
  }

  const skip = (options.page - 1) * options.limit;
  const [total, batches] = await Promise.all([
    BatchModel.countDocuments(filter),
    BatchModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("cropId", CROP_POPULATE_FIELDS)
      .populate("operator", "name email farmName role isVerified")
      .lean(),
  ]);

  const leanBatches = batches as unknown as BatchLean[];
  const summaries = await getOrderSummariesByBatchId(leanBatches.map((batch) => batch._id));

  return {
    data: leanBatches.map((batch) => {
      const summary = summaries.get(String(batch._id));
      return {
        ...serializeBatchWithOperator(batch),
        orderSummary: {
          totalOrders: summary?.totalOrders ?? 0,
          pendingOrders: summary?.pendingOrders ?? 0,
          paidOrders: summary?.paidOrders ?? 0,
          paidRevenue: summary?.paidRevenue ?? 0,
        },
      };
    }),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getAdminBatchById(id: string) {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;

  const batch = (await BatchModel.findById(id)
    .populate("cropId", CROP_POPULATE_FIELDS)
    .populate("operator", "name email farmName role isVerified")
    .lean()) as BatchLean | null;
  if (!batch) return null;

  const summaries = await getOrderSummariesByBatchId([batch._id]);
  const summary = summaries.get(String(batch._id));

  return {
    ...serializeBatchWithOperator(batch),
    orderSummary: {
      totalOrders: summary?.totalOrders ?? 0,
      pendingOrders: summary?.pendingOrders ?? 0,
      paidOrders: summary?.paidOrders ?? 0,
      paidRevenue: summary?.paidRevenue ?? 0,
    },
  };
}
