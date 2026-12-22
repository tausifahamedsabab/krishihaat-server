import mongoose from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { BatchModel } from "../batches/batch.model.js";
import { OrderModel } from "./order.model.js";

/** How long an allocated preorder has to complete payment. */
export const PREORDER_ALLOCATION_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface PreorderAllocationSummary {
  /** Allocations released because their payment window expired. */
  released: number;
  /** Order ids that received a full-quantity allocation. */
  allocated: string[];
}

interface AllocatableOrderLean {
  _id: mongoose.Types.ObjectId;
  quantityKg: number;
}

function assertValidBatchId(batchId: string): void {
  if (!mongoose.Types.ObjectId.isValid(batchId)) {
    throw new HttpError(404, "Batch not found.");
  }
}

/**
 * Releases allocations whose 24h payment window has expired, returning the
 * reserved stock to the batch. Runs before every allocation pass.
 *
 * Stock safety without transactions: each step is a single-document atomic
 * compare-and-swap. The order is claimed first (allocated -> expired), then
 * the stock is returned. Two runners can never release the same allocation
 * twice, and a crash between the two writes can only leave stock reserved
 * (conservative), never double-credit or negative stock.
 */
async function releaseExpiredAllocations(batchId: string, now: Date): Promise<number> {
  let released = 0;

  while (true) {
    const expired = (await OrderModel.findOne({
      batch: batchId,
      orderType: "preorder",
      preorderState: "allocated",
      status: "pending_payment",
      allocationExpiresAt: { $lte: now },
    })
      .sort({ allocationExpiresAt: 1, _id: 1 })
      .lean()) as AllocatableOrderLean | null;
    if (!expired) break;

    const claimed = await OrderModel.findOneAndUpdate(
      {
        _id: expired._id,
        orderType: "preorder",
        preorderState: "allocated",
        status: "pending_payment",
      },
      {
        $set: {
          status: "cancelled",
          preorderState: "expired",
          allocatedAt: null,
          allocationExpiresAt: null,
        },
      },
      { returnDocument: "after" },
    ).lean();
    if (!claimed) continue;

    await BatchModel.updateOne({ _id: batchId }, { $inc: { availableKg: expired.quantityKg } });
    released += 1;
  }

  return released;
}

/**
 * Allocates stock to the oldest queued preorder first, one full order at a
 * time. Strict FIFO: if the oldest order cannot be fully covered, nothing
 * younger is allocated. Each allocation reserves stock with a conditional
 * atomic decrement, then claims the order with a compare-and-swap; a lost
 * claim returns the reservation and moves on. An order is allocated at most
 * once and stock can never go negative.
 */
async function allocateQueuedPreorders(batchId: string, now: Date): Promise<string[]> {
  const allocated: string[] = [];

  while (true) {
    const next = (await OrderModel.findOne({
      batch: batchId,
      orderType: "preorder",
      preorderState: "queued",
      status: "pending_payment",
    })
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as AllocatableOrderLean | null;
    if (!next) break;

    const reserved = await BatchModel.findOneAndUpdate(
      { _id: batchId, availableKg: { $gte: next.quantityKg } },
      { $inc: { availableKg: -next.quantityKg } },
      { returnDocument: "after" },
    ).lean();
    if (!reserved) break;

    const claimed = (await OrderModel.findOneAndUpdate(
      {
        _id: next._id,
        orderType: "preorder",
        preorderState: "queued",
        status: "pending_payment",
      },
      {
        $set: {
          preorderState: "allocated",
          allocatedAt: now,
          allocationExpiresAt: new Date(now.getTime() + PREORDER_ALLOCATION_WINDOW_MS),
        },
      },
      { returnDocument: "after" },
    ).lean()) as AllocatableOrderLean | null;

    if (!claimed) {
      // Another runner claimed this order; give the reservation back.
      await BatchModel.updateOne({ _id: batchId }, { $inc: { availableKg: next.quantityKg } });
      continue;
    }

    allocated.push(String(claimed._id));
  }

  return allocated;
}

/**
 * Releases expired allocations and then allocates available stock to the
 * FIFO preorder queue of one batch. Safe to rerun at any time (idempotent
 * for an unchanged queue); called after stock arrivals and by the scheduled
 * expiry sweep.
 */
export async function processPreorderAllocations(
  batchId: string,
  now: Date = new Date(),
): Promise<PreorderAllocationSummary> {
  assertValidBatchId(batchId);
  const released = await releaseExpiredAllocations(batchId, now);
  const allocated = await allocateQueuedPreorders(batchId, now);
  return { released, allocated };
}

export interface PreorderExpirySweepSummary {
  /** Batches that had at least one overdue allocation processed. */
  batches: number;
  released: number;
  allocated: string[];
}

/**
 * Sweeps every batch with an overdue allocation: releases the expired ones
 * and reallocates their stock to the FIFO queue. The database is the source
 * of truth, so rerunning after a restart or a missed tick simply finds the
 * remaining overdue allocations; compare-and-swap claims keep concurrent
 * sweeps (multiple instances) from releasing one allocation twice.
 */
export async function processExpiredPreorderAllocations(
  now: Date = new Date(),
): Promise<PreorderExpirySweepSummary> {
  const batchIds = (await OrderModel.distinct("batch", {
    orderType: "preorder",
    preorderState: "allocated",
    status: "pending_payment",
    allocationExpiresAt: { $lte: now },
  })) as unknown as mongoose.Types.ObjectId[];

  const summary: PreorderExpirySweepSummary = { batches: 0, released: 0, allocated: [] };
  for (const batchId of batchIds) {
    const batchSummary = await processPreorderAllocations(String(batchId), now);
    summary.batches += 1;
    summary.released += batchSummary.released;
    summary.allocated.push(...batchSummary.allocated);
  }
  return summary;
}
