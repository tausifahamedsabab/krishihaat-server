import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { BSON, ObjectId } from "mongodb";

import { connectDatabase, disconnectDatabase } from "../src/config/db.js";
import { env } from "../src/config/env.js";

/**
 * Legacy orders/payments migration (one-shot production data repair).
 *
 * The 6 production orders and 6 payments were seeded before the schema
 * alignment: orders use `batch` (not `batchId`), status `paid`, and no
 * `paymentStatus`/`tranId`/`orderType`; payments use `order` (not `orderId`),
 * `gatewayValidationId` (not `valId`), no `batchId`, and status `validated`.
 * Current serializers/aggregations read only the new names, so these records
 * misreport everywhere (history badges, revenue, stats, notifications).
 *
 * This script performs ONLY these guarded, additive changes:
 *   payments: status validated -> VALID
 *             order -> orderId, gatewayValidationId -> valId,
 *             batchId from the linked order (where missing)
 *   orders:   batch -> batchId, tranId from the linked payment,
 *             orderType -> "normal" (verified legacy paid orders only),
 *             paymentStatus -> "paid" (where missing), status paid -> confirmed
 *
 * Deliberately NOT done (no reliable historical source — never fabricated):
 * - snapshot fields (batchTitle/cropName/image/harvestDate/pricePerKg/...):
 *   current batch values are NOT historical snapshots, so they are not copied.
 * - payments.cardType: no source exists on legacy records; stays absent.
 *
 * Safety model:
 * - Dry-run by default (read-only). Writes require BOTH `--apply` and
 *   `--confirm-target=test`, against database `test` on the BazarDor cluster
 *   (hostname asserted), selected explicitly by name — no fallback database.
 * - Requires the Phase 1 rollback manifest AND full orders/payments backups
 *   (private files outside git). Manifest, backups and live documents must
 *   agree exactly (IDs, legacy statuses, source values, amounts, 1:1 linkage,
 *   distinct tranIds) or the run aborts before any write.
 * - Never overwrites a non-null canonical field with a different value:
 *   conflicts abort; already-equal values are counted as already-done, which
 *   is what makes a second run modify zero documents.
 * - No transactions are used (the deployment deliberately avoids them; see
 *   DECISIONS.md). Atomicity is instead provided by per-document guarded
 *   updates plus automated rollback: on any failure part-way, fields added
 *   by this run are removed and statuses restored, guarded by the values
 *   this run wrote. A re-run after a completed migration plans zero writes.
 * - In apply mode a NEW rollback manifest (before-values per document) is
 *   written to `--rollback-out` (must not already exist) BEFORE the first
 *   write; if that fails, nothing is written.
 * - Legacy fields are never removed or modified. Orders/payments/users/
 *   crops/batches data beyond the fields above is untouched. `updatedAt`
 *   is never modified (raw driver updates).
 * - Never runs automatically at deployment or startup; manual invocation
 *   after explicit approval only.
 *
 * Dry-run (read-only):
 *   npm run migrate:legacy-orders-payments -- --manifest <path> --orders-backup <path> --payments-backup <path>
 *
 * Apply (separate explicit approval required):
 *   npm run migrate:legacy-orders-payments -- --apply --confirm-target=test --manifest <path> --orders-backup <path> --payments-backup <path> --rollback-out <new-path>
 *
 * Required environment: MONGODB_URI (never printed).
 */

export const EXPECTED_DATABASE = "test";
export const EXPECTED_CLUSTER_MARKER = "bazardor";
export const EXPECTED_LEGACY_ORDERS = 6;
export const EXPECTED_LEGACY_PAYMENTS = 6;

const CURRENT_ORDER_STATUSES = ["pending", "confirmed", "dispatched", "delivered", "failed", "cancelled"] as const;
const CURRENT_PAYMENT_STATUSES = ["initiated", "VALID", "FAILED", "CANCELLED"] as const;

export interface LiveOrderDoc {
  _id: ObjectId | string;
  status?: unknown;
  paymentStatus?: unknown;
  batchId?: unknown;
  batch?: unknown;
  tranId?: unknown;
  orderType?: unknown;
  totalAmount?: unknown;
  user?: unknown;
  [key: string]: unknown;
}

export interface LivePaymentDoc {
  _id: ObjectId | string;
  status?: unknown;
  orderId?: unknown;
  order?: unknown;
  batchId?: unknown;
  valId?: unknown;
  gatewayValidationId?: unknown;
  tranId?: unknown;
  amount?: unknown;
  currency?: unknown;
  [key: string]: unknown;
}

export interface LiveBatchRef {
  _id: ObjectId | string;
}

export interface MigrationCollection<T> {
  findAll(): Promise<T[]>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
}

export interface MigrationDeps {
  orders: MigrationCollection<LiveOrderDoc>;
  payments: MigrationCollection<LivePaymentDoc>;
  batches: MigrationCollection<LiveBatchRef>;
  manifest: { database?: string; orders: unknown; payments: unknown };
  backupOrders: unknown[];
  backupPayments: unknown[];
  clusterHostname: string;
  database: string;
  /** Required in apply mode; must refuse to overwrite an existing file. */
  writeRollbackManifest?: (path: string, contents: string) => Promise<void>;
  rollbackOutPath?: string;
}

export interface PlanOp {
  collection: "orders" | "payments";
  id: string;
  label: string;
  filter: Record<string, unknown>;
  set: Record<string, unknown>;
}

export interface MigrationReport {
  applied: boolean;
  database: string;
  planned: {
    paymentsStatus: number;
    paymentsOrderId: number;
    paymentsValId: number;
    paymentsBatchId: number;
    ordersBatchId: number;
    ordersTranId: number;
    ordersType: number;
    ordersPaymentStatus: number;
    ordersStatus: number;
  };
  alreadyDone: { orders: number; payments: number };
  rolledBack?: boolean;
}

export class OrdersPaymentsPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrdersPaymentsPreflightError";
  }
}

export class OrdersPaymentsApplyError extends Error {
  readonly rolledBack: boolean;

  constructor(message: string, rolledBack: boolean) {
    super(message);
    this.name = "OrdersPaymentsApplyError";
    this.rolledBack = rolledBack;
  }
}

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  if (a instanceof ObjectId || b instanceof ObjectId) return String(a) === String(b);
  return a === b;
}

function indexById<T extends { _id: ObjectId | string }>(docs: T[], label: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const doc of docs) {
    const id = String(doc._id);
    if (!ObjectId.isValid(id)) {
      throw new OrdersPaymentsPreflightError(`${label} contains an invalid _id: ${id}`);
    }
    if (map.has(id)) {
      throw new OrdersPaymentsPreflightError(`${label} contains duplicate _id ${id}.`);
    }
    map.set(id, doc);
  }
  return map;
}

interface ManifestEntry {
  _id: string;
  status: string;
  paymentStatus?: unknown;
}

function validateManifestEntries(
  raw: unknown,
  label: string,
  expectedStatus: string,
): ManifestEntry[] {
  if (!Array.isArray(raw)) {
    throw new OrdersPaymentsPreflightError(`Rollback manifest ${label} is not an array.`);
  }
  return raw.map((entry) => {
    const record = entry as Partial<ManifestEntry> | null;
    const id = typeof record?._id === "string" ? record._id : "";
    if (!ObjectId.isValid(id)) {
      throw new OrdersPaymentsPreflightError(`Rollback manifest ${label} contains an invalid _id.`);
    }
    if (record?.status !== expectedStatus) {
      throw new OrdersPaymentsPreflightError(
        `Rollback manifest ${label} ${id} has unexpected status "${String(record?.status)}" (expected "${expectedStatus}").`,
      );
    }
    return { _id: id, status: expectedStatus, paymentStatus: record?.paymentStatus };
  });
}

export interface BuiltMigrationPlan {
  ops: PlanOp[];
  alreadyDoneOrders: number;
  alreadyDonePayments: number;
  rollbackManifest: {
    database: string;
    orders: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
  };
}

export function buildMigrationPlan(
  liveOrders: LiveOrderDoc[],
  livePayments: LivePaymentDoc[],
  liveBatches: LiveBatchRef[],
  backupOrders: Array<Record<string, unknown>>,
  backupPayments: Array<Record<string, unknown>>,
  manifestOrdersRaw: unknown,
  manifestPaymentsRaw: unknown,
): BuiltMigrationPlan {
  const manifestOrders = validateManifestEntries(manifestOrdersRaw, "orders", "paid");
  const manifestPayments = validateManifestEntries(manifestPaymentsRaw, "payments", "validated");
  if (manifestOrders.length !== EXPECTED_LEGACY_ORDERS) {
    throw new OrdersPaymentsPreflightError(
      `Manifest must list exactly ${EXPECTED_LEGACY_ORDERS} orders, found ${manifestOrders.length}.`,
    );
  }
  if (manifestPayments.length !== EXPECTED_LEGACY_PAYMENTS) {
    throw new OrdersPaymentsPreflightError(
      `Manifest must list exactly ${EXPECTED_LEGACY_PAYMENTS} payments, found ${manifestPayments.length}.`,
    );
  }
  for (const entry of manifestOrders) {
    if (!isEmptyValue(entry.paymentStatus)) {
      throw new OrdersPaymentsPreflightError(
        `Manifest order ${entry._id} unexpectedly carries paymentStatus "${String(entry.paymentStatus)}".`,
      );
    }
  }

  const liveOrderById = indexById(liveOrders, "live orders");
  const livePaymentById = indexById(livePayments, "live payments");
  const backupOrderById = indexById(backupOrders as Array<{ _id: ObjectId | string }>, "backup orders");
  const backupPaymentById = indexById(backupPayments as Array<{ _id: ObjectId | string }>, "backup payments");
  const liveBatchIds = new Set(liveBatches.map((b) => String(b._id)));

  // Manifest == backups, exactly.
  const assertSameIds = (a: Set<string>, b: Set<string>, label: string) => {
    if (a.size !== b.size || [...a].some((id) => !b.has(id))) {
      throw new OrdersPaymentsPreflightError(`${label} ID sets do not match the rollback manifest.`);
    }
  };
  assertSameIds(new Set(backupOrderById.keys()), new Set(manifestOrders.map((o) => o._id)), "Backup orders");
  assertSameIds(new Set(backupPaymentById.keys()), new Set(manifestPayments.map((p) => p._id)), "Backup payments");

  // Legacy candidate sets in live data must equal the manifest sets; extra
  // current-schema documents are ignored (never touched), extra legacy
  // documents abort.
  const legacyOrderIds = new Set(
    liveOrders.filter((o) => o.status === "paid").map((o) => String(o._id)),
  );
  const manifestOrderIds = new Set(manifestOrders.map((o) => o._id));
  for (const id of legacyOrderIds) {
    if (!manifestOrderIds.has(id)) {
      throw new OrdersPaymentsPreflightError(`Unexpected legacy order ${id} is not in the rollback manifest.`);
    }
  }
  const legacyPaymentIds = new Set(
    livePayments.filter((p) => p.status === "validated").map((p) => String(p._id)),
  );
  const manifestPaymentIds = new Set(manifestPayments.map((p) => p._id));
  for (const id of legacyPaymentIds) {
    if (!manifestPaymentIds.has(id)) {
      throw new OrdersPaymentsPreflightError(`Unexpected legacy payment ${id} is not in the rollback manifest.`);
    }
  }
  for (const id of manifestOrderIds) {
    if (!liveOrderById.has(id)) {
      throw new OrdersPaymentsPreflightError(`Manifest order ${id} is missing from the live database.`);
    }
  }
  for (const id of manifestPaymentIds) {
    if (!livePaymentById.has(id)) {
      throw new OrdersPaymentsPreflightError(`Manifest payment ${id} is missing from the live database.`);
    }
  }

  // Backup vs live source-value agreement (drift detection).
  for (const entry of manifestOrders) {
    const live = liveOrderById.get(entry._id) as LiveOrderDoc;
    const backup = backupOrderById.get(entry._id) as Record<string, unknown>;
    if (!sameValue(live.batch, backup.batch) || !sameValue(live.totalAmount, backup.totalAmount)) {
      throw new OrdersPaymentsPreflightError(`Order ${entry._id} source fields drifted from backup. Aborting.`);
    }
  }
  for (const entry of manifestPayments) {
    const live = livePaymentById.get(entry._id) as LivePaymentDoc;
    const backup = backupPaymentById.get(entry._id) as Record<string, unknown>;
    if (
      !sameValue(live.order, backup.order) ||
      !sameValue(live.gatewayValidationId, backup.gatewayValidationId) ||
      !sameValue(live.tranId, backup.tranId) ||
      !sameValue(live.amount, backup.amount)
    ) {
      throw new OrdersPaymentsPreflightError(`Payment ${entry._id} source fields drifted from backup. Aborting.`);
    }
  }

  // Linkage: exactly one payment per legacy order, distinct tranIds, amounts match.
  const paymentsByOrderRef = new Map<string, LivePaymentDoc[]>();
  for (const payment of livePayments) {
    const ref = payment.orderId ?? payment.order;
    if (isEmptyValue(ref)) continue;
    const key = String(ref);
    const list = paymentsByOrderRef.get(key) ?? [];
    list.push(payment);
    paymentsByOrderRef.set(key, list);
  }

  const seenTranIds = new Set<string>();
  const linkedPaymentByOrderId = new Map<string, LivePaymentDoc>();
  for (const entry of manifestPayments) {
    const payment = livePaymentById.get(entry._id) as LivePaymentDoc;
    const tranId = payment.tranId;
    if (typeof tranId !== "string" || tranId.trim() === "") {
      throw new OrdersPaymentsPreflightError(`Payment ${entry._id} has no usable tranId. Aborting.`);
    }
    if (seenTranIds.has(tranId)) {
      throw new OrdersPaymentsPreflightError(`Duplicate tranId on payment ${entry._id}. Aborting.`);
    }
    seenTranIds.add(tranId);
    if (payment.currency !== "BDT") {
      throw new OrdersPaymentsPreflightError(`Payment ${entry._id} currency is not BDT. Aborting.`);
    }
  }
  for (const entry of manifestOrders) {
    const order = liveOrderById.get(entry._id) as LiveOrderDoc;
    const linked = paymentsByOrderRef.get(entry._id) ?? [];
    if (linked.length !== 1) {
      throw new OrdersPaymentsPreflightError(
        `Order ${entry._id} has ${linked.length} linked payment(s), expected exactly 1. Aborting.`,
      );
    }
    const payment = linked[0] as LivePaymentDoc;
    linkedPaymentByOrderId.set(entry._id, payment);
    const amount = Number(payment.amount);
    const total = Number(order.totalAmount);
    if (!Number.isFinite(amount) || !Number.isFinite(total) || Math.abs(amount - total) > 0.005) {
      throw new OrdersPaymentsPreflightError(`Order ${entry._id} amount does not match its payment. Aborting.`);
    }
    if (isEmptyValue(order.batch) && isEmptyValue(order.batchId)) {
      throw new OrdersPaymentsPreflightError(`Order ${entry._id} has no batch reference. Aborting.`);
    }
    const batchRef = order.batchId ?? order.batch;
    if (!liveBatchIds.has(String(batchRef))) {
      throw new OrdersPaymentsPreflightError(`Order ${entry._id} batch reference does not resolve. Aborting.`);
    }
  }

  // Unknown statuses on manifest documents abort; partially migrated shapes abort.
  for (const entry of manifestOrders) {
    const order = liveOrderById.get(entry._id) as LiveOrderDoc;
    const migrated =
      order.status === "confirmed" &&
      order.paymentStatus === "paid" &&
      !isEmptyValue(order.batchId) &&
      !isEmptyValue(order.tranId) &&
      order.orderType === "normal";
    const pristine = order.status === "paid";
    if (!migrated && !pristine) {
      throw new OrdersPaymentsPreflightError(
        `Order ${entry._id} has unexpected/partial status shape (status=${String(order.status)}, paymentStatus=${String(order.paymentStatus)}). Aborting for manual review.`,
      );
    }
    if (migrated && CURRENT_ORDER_STATUSES.includes(order.status as (typeof CURRENT_ORDER_STATUSES)[number]) === false) {
      throw new OrdersPaymentsPreflightError(`Order ${entry._id} has an unknown status. Aborting.`);
    }
  }
  for (const entry of manifestPayments) {
    const payment = livePaymentById.get(entry._id) as LivePaymentDoc;
    const migrated =
      payment.status === "VALID" &&
      !isEmptyValue(payment.orderId) &&
      !isEmptyValue(payment.valId) &&
      !isEmptyValue(payment.batchId);
    const pristine = payment.status === "validated";
    if (!migrated && !pristine) {
      throw new OrdersPaymentsPreflightError(
        `Payment ${entry._id} has unexpected/partial status shape (status=${String(payment.status)}). Aborting for manual review.`,
      );
    }
    if (!pristine && !CURRENT_PAYMENT_STATUSES.includes(payment.status as (typeof CURRENT_PAYMENT_STATUSES)[number])) {
      throw new OrdersPaymentsPreflightError(`Payment ${entry._id} has an unknown status. Aborting.`);
    }
  }

  const ops: PlanOp[] = [];
  let alreadyDoneOrders = 0;
  let alreadyDonePayments = 0;

  const planCopy = (
    collection: "orders" | "payments",
    doc: Record<string, unknown>,
    destField: string,
    derived: unknown,
  ): boolean => {
    const id = String(doc._id);
    const existing = doc[destField];
    if (isEmptyValue(existing)) {
      ops.push({
        collection,
        id,
        label: `${collection}.${destField}`,
        filter: {
          _id: doc._id as ObjectId,
          $or: [{ [destField]: { $exists: false } }, { [destField]: null }, { [destField]: "" }],
        },
        set: { [destField]: derived },
      });
      return false;
    }
    if (sameValue(existing, derived)) return true;
    throw new OrdersPaymentsPreflightError(
      `${collection} ${id} already has a conflicting ${destField} value. Refusing to overwrite.`,
    );
  };

  for (const entry of manifestPayments) {
    const payment = livePaymentById.get(entry._id) as LivePaymentDoc;
    const order = liveOrderById.get(String(payment.order ?? payment.orderId)) as LiveOrderDoc;

    if (payment.status === "validated") {
      ops.push({
        collection: "payments",
        id: entry._id,
        label: "payments.status",
        filter: { _id: payment._id as ObjectId, status: "validated" },
        set: { status: "VALID" },
      });
    }
    planCopy("payments", payment as Record<string, unknown>, "orderId", payment.order ?? payment.orderId);
    planCopy("payments", payment as Record<string, unknown>, "valId", payment.gatewayValidationId);
    planCopy("payments", payment as Record<string, unknown>, "batchId", order.batchId ?? order.batch);
    const hasOps = ops.some((op) => op.collection === "payments" && op.id === entry._id);
    if (!hasOps) alreadyDonePayments += 1;
  }

  for (const entry of manifestOrders) {
    const order = liveOrderById.get(entry._id) as LiveOrderDoc;
    const payment = linkedPaymentByOrderId.get(entry._id) as LivePaymentDoc;
    planCopy("orders", order as Record<string, unknown>, "batchId", order.batch ?? order.batchId);
    planCopy("orders", order as Record<string, unknown>, "tranId", payment.tranId);
    // orderType: only missing -> "normal" for these verified legacy paid orders.
    if (isEmptyValue(order.orderType)) {
      ops.push({
        collection: "orders",
        id: entry._id,
        label: "orders.orderType",
        filter: { _id: order._id as ObjectId, orderType: { $exists: false } },
        set: { orderType: "normal" },
      });
    } else if (order.orderType !== "normal") {
      throw new OrdersPaymentsPreflightError(
        `Order ${entry._id} already has orderType "${String(order.orderType)}". Refusing to overwrite.`,
      );
    }
    if (isEmptyValue(order.paymentStatus)) {
      ops.push({
        collection: "orders",
        id: entry._id,
        label: "orders.paymentStatus",
        filter: { _id: order._id as ObjectId, paymentStatus: { $exists: false } },
        set: { paymentStatus: "paid" },
      });
    } else if (order.paymentStatus !== "paid") {
      throw new OrdersPaymentsPreflightError(
        `Order ${entry._id} already has paymentStatus "${String(order.paymentStatus)}". Refusing to overwrite.`,
      );
    }
    if (order.status === "paid") {
      ops.push({
        collection: "orders",
        id: entry._id,
        label: "orders.status",
        filter: { _id: order._id as ObjectId, status: "paid" },
        set: { status: "confirmed" },
      });
    }
    const hasOps = ops.some((op) => op.collection === "orders" && op.id === entry._id);
    if (!hasOps) alreadyDoneOrders += 1;
  }

  const rollbackManifest = {
    database: EXPECTED_DATABASE,
    orders: manifestOrders.map((entry) => {
      const order = liveOrderById.get(entry._id) as LiveOrderDoc;
      return {
        _id: entry._id,
        status: String(order.status),
        paymentStatus: order.paymentStatus ?? null,
        batchId: order.batchId ? String(order.batchId) : null,
        tranId: order.tranId ?? null,
        orderType: order.orderType ?? null,
      };
    }),
    payments: manifestPayments.map((entry) => {
      const payment = livePaymentById.get(entry._id) as LivePaymentDoc;
      return {
        _id: entry._id,
        status: String(payment.status),
        orderId: payment.orderId ? String(payment.orderId) : null,
        valId: payment.valId ?? null,
        batchId: payment.batchId ? String(payment.batchId) : null,
      };
    }),
  };

  return { ops, alreadyDoneOrders, alreadyDonePayments, rollbackManifest };
}

function rollbackOpFor(op: PlanOp): { collection: PlanOp["collection"]; filter: Record<string, unknown>; update: Record<string, unknown> } {
  const setEntries = Object.entries(op.set);
  // Status ops restore the legacy value; field-add ops unset the added field.
  if (op.label === "payments.status") {
    return { collection: op.collection, filter: { _id: new ObjectId(op.id), status: "VALID" }, update: { $set: { status: "validated" } } };
  }
  if (op.label === "orders.status") {
    return { collection: op.collection, filter: { _id: new ObjectId(op.id), status: "confirmed" }, update: { $set: { status: "paid" } } };
  }
  const [field, value] = setEntries[0] as [string, unknown];
  return {
    collection: op.collection,
    filter: { _id: new ObjectId(op.id), [field]: value },
    update: { $unset: { [field]: "" } },
  };
}

export async function runMigration(
  deps: MigrationDeps,
  options: { apply: boolean; confirmTarget?: string },
): Promise<MigrationReport> {
  if (deps.database !== EXPECTED_DATABASE) {
    throw new OrdersPaymentsPreflightError(
      `Refusing to run against database "${deps.database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (!deps.clusterHostname.toLowerCase().includes(EXPECTED_CLUSTER_MARKER)) {
    throw new OrdersPaymentsPreflightError(
      `Refusing to run: cluster hostname "${deps.clusterHostname}" does not match the expected BazarDor cluster.`,
    );
  }
  if (deps.manifest.database !== undefined && deps.manifest.database !== EXPECTED_DATABASE) {
    throw new OrdersPaymentsPreflightError(
      `Rollback manifest was taken from database "${String(deps.manifest.database)}", expected "${EXPECTED_DATABASE}". Aborting.`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new OrdersPaymentsPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }
  if (options.apply && (!deps.rollbackOutPath || !deps.writeRollbackManifest)) {
    throw new OrdersPaymentsPreflightError(
      "Apply mode requires --rollback-out <path> (a new private rollback manifest location). Refusing to write.",
    );
  }

  const [liveOrders, livePayments, liveBatches] = await Promise.all([
    deps.orders.findAll(),
    deps.payments.findAll(),
    deps.batches.findAll(),
  ]);
  const plan = buildMigrationPlan(
    liveOrders,
    livePayments,
    liveBatches,
    deps.backupOrders as Array<Record<string, unknown>>,
    deps.backupPayments as Array<Record<string, unknown>>,
    deps.manifest.orders,
    deps.manifest.payments,
  );

  const countLabel = (label: string) => plan.ops.filter((op) => op.label === label).length;
  const report: MigrationReport = {
    applied: false,
    database: deps.database,
    planned: {
      paymentsStatus: countLabel("payments.status"),
      paymentsOrderId: countLabel("payments.orderId"),
      paymentsValId: countLabel("payments.valId"),
      paymentsBatchId: countLabel("payments.batchId"),
      ordersBatchId: countLabel("orders.batchId"),
      ordersTranId: countLabel("orders.tranId"),
      ordersType: countLabel("orders.orderType"),
      ordersPaymentStatus: countLabel("orders.paymentStatus"),
      ordersStatus: countLabel("orders.status"),
    },
    alreadyDone: { orders: plan.alreadyDoneOrders, payments: plan.alreadyDonePayments },
  };

  if (!options.apply) {
    return report;
  }

  // Persist the rollback manifest BEFORE any write; fail closed if it cannot.
  await (deps.writeRollbackManifest as NonNullable<MigrationDeps["writeRollbackManifest"]>)(
    deps.rollbackOutPath as string,
    JSON.stringify({ generatedAt: new Date().toISOString(), ...plan.rollbackManifest }, null, 2),
  );

  const completed: PlanOp[] = [];
  try {
    for (const op of plan.ops) {
      const collection = op.collection === "orders" ? deps.orders : deps.payments;
      const result = await collection.updateOne(op.filter, { $set: op.set });
      if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
        throw new Error(
          `Guarded update failed for ${op.label} on ${op.id}: matched ${result.matchedCount}, modified ${result.modifiedCount}.`,
        );
      }
      completed.push(op);
    }
  } catch (applyError) {
    let rolledBack = true;
    for (const op of [...completed].reverse()) {
      const rollback = rollbackOpFor(op);
      const collection = rollback.collection === "orders" ? deps.orders : deps.payments;
      try {
        const result = await collection.updateOne(rollback.filter, rollback.update);
        if (result.matchedCount !== 1) rolledBack = false;
      } catch {
        rolledBack = false;
      }
    }
    const reason = applyError instanceof Error ? applyError.message : "unknown write failure";
    throw new OrdersPaymentsApplyError(
      `Migration failed part-way (${reason}). ` +
        (rolledBack
          ? "Fields added by this run were rolled back to the pre-migration state."
          : "ROLLBACK INCOMPLETE - inspect the database against the rollback manifests before doing anything else."),
      rolledBack,
    );
  }

  report.applied = true;
  return report;
}

export interface MigrationCliOptions {
  apply: boolean;
  confirmTarget?: string;
  manifestPath?: string;
  ordersBackupPath?: string;
  paymentsBackupPath?: string;
  rollbackOutPath?: string;
  database: string;
}

export function parseMigrationArgs(argv: string[]): MigrationCliOptions {
  const options: MigrationCliOptions = { apply: false, database: EXPECTED_DATABASE };

  const takeValue = (arg: string, indexRef: { i: number }): string => {
    if (arg.includes("=")) return arg.slice(arg.indexOf("=") + 1);
    const next = argv[indexRef.i + 1];
    if (next === undefined) throw new OrdersPaymentsPreflightError(`Argument ${arg} requires a value.`);
    indexRef.i += 1;
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const indexRef = { i };
    if (arg === "--dry-run") options.apply = false;
    else if (arg === "--apply") options.apply = true;
    else if (arg === "--confirm-target" || arg.startsWith("--confirm-target=")) options.confirmTarget = takeValue(arg, indexRef);
    else if (arg === "--manifest" || arg.startsWith("--manifest=")) options.manifestPath = takeValue(arg, indexRef);
    else if (arg === "--orders-backup" || arg.startsWith("--orders-backup=")) options.ordersBackupPath = takeValue(arg, indexRef);
    else if (arg === "--payments-backup" || arg.startsWith("--payments-backup=")) options.paymentsBackupPath = takeValue(arg, indexRef);
    else if (arg === "--rollback-out" || arg.startsWith("--rollback-out=")) options.rollbackOutPath = takeValue(arg, indexRef);
    else if (arg === "--database" || arg.startsWith("--database=")) options.database = takeValue(arg, indexRef);
    else throw new OrdersPaymentsPreflightError(`Unknown argument "${arg}".`);
    i = indexRef.i;
  }

  if (options.database !== EXPECTED_DATABASE) {
    throw new OrdersPaymentsPreflightError(
      `Refusing database "${options.database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new OrdersPaymentsPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }
  if (!options.manifestPath || !options.ordersBackupPath || !options.paymentsBackupPath) {
    throw new OrdersPaymentsPreflightError(
      "Both --orders-backup/--payments-backup and --manifest are required (verified private backups, outside git).",
    );
  }
  if (options.apply && !options.rollbackOutPath) {
    throw new OrdersPaymentsPreflightError(
      "Apply mode requires --rollback-out <new-path> for the generated rollback manifest. Refusing to write.",
    );
  }

  return options;
}

export function parseBackupArray(text: string): unknown[] {
  const parsed = BSON.EJSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new OrdersPaymentsPreflightError("Backup file does not contain a JSON array.");
  }
  return parsed;
}

async function loadBackupArray(path: string): Promise<unknown[]> {
  try {
    return parseBackupArray(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof OrdersPaymentsPreflightError) {
      throw new OrdersPaymentsPreflightError(`Backup file ${path}: ${error.message}`);
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const cli = parseMigrationArgs(process.argv.slice(2));

  if (!env.mongodbUri) {
    throw new Error("MONGODB_URI is not configured in the server environment.");
  }
  const clusterHostname = new URL(env.mongodbUri).hostname;
  if (!clusterHostname.toLowerCase().includes(EXPECTED_CLUSTER_MARKER)) {
    throw new OrdersPaymentsPreflightError(
      `Cluster hostname "${clusterHostname}" does not match the expected BazarDor cluster. Aborting.`,
    );
  }

  const [manifestRaw, backupOrders, backupPayments] = await Promise.all([
    readFile(cli.manifestPath as string, "utf8").then((t) => JSON.parse(t) as { database?: string; orders: unknown; payments: unknown }),
    loadBackupArray(cli.ordersBackupPath as string),
    loadBackupArray(cli.paymentsBackupPath as string),
  ]);

  await connectDatabase();
  try {
    const mongoose = (await import("mongoose")).default;
    const db = mongoose.connection.db;
    if (!db || db.databaseName !== EXPECTED_DATABASE) {
      throw new OrdersPaymentsPreflightError(
        `Connected database is "${db?.databaseName ?? "<none>"}", expected "${EXPECTED_DATABASE}". Aborting.`,
      );
    }

    const wrap = <T>(name: string): MigrationCollection<T> => ({
      async findAll() {
        return (await db.collection(name).find({}).toArray()) as unknown as T[];
      },
      async updateOne(filter, update) {
        return db.collection(name).updateOne(filter, update);
      },
    });

    const report = await runMigration(
      {
        orders: wrap<LiveOrderDoc>("orders"),
        payments: wrap<LivePaymentDoc>("payments"),
        batches: wrap<LiveBatchRef>("batches"),
        manifest: manifestRaw,
        backupOrders,
        backupPayments,
        clusterHostname,
        database: cli.database,
        rollbackOutPath: cli.rollbackOutPath,
        writeRollbackManifest: async (path, contents) => {
          await writeFile(path, contents, { encoding: "utf8", flag: "wx" });
        },
      },
      { apply: cli.apply, confirmTarget: cli.confirmTarget },
    );

    console.log(`Cluster: ${clusterHostname}`);
    console.log(`Database: ${report.database}`);
    console.log(`Mode: ${report.applied ? "APPLY" : "DRY-RUN (no writes)"}`);
    console.log(
      `Planned: payments.status=${report.planned.paymentsStatus} payments.orderId=${report.planned.paymentsOrderId} payments.valId=${report.planned.paymentsValId} payments.batchId=${report.planned.paymentsBatchId} orders.batchId=${report.planned.ordersBatchId} orders.tranId=${report.planned.ordersTranId} orders.orderType=${report.planned.ordersType} orders.paymentStatus=${report.planned.ordersPaymentStatus} orders.status=${report.planned.ordersStatus}`,
    );
    console.log(`Already done (skipped): orders=${report.alreadyDone.orders} payments=${report.alreadyDone.payments}`);
    if (report.applied) {
      console.log(`Rollback manifest written to: ${cli.rollbackOutPath}`);
      console.log("Migration applied and verified. Legacy fields are preserved.");
    } else {
      console.log("Dry-run complete. No writes occurred.");
    }
  } finally {
    await disconnectDatabase();
  }
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;

if (entryPoint === import.meta.url) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Migration aborted: ${message}`);
    process.exit(1);
  });
}
