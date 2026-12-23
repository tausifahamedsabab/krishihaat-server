import assert from "node:assert/strict";
import { test } from "node:test";

import { ObjectId } from "mongodb";

import {
  EXPECTED_DATABASE,
  OrdersPaymentsApplyError,
  OrdersPaymentsPreflightError,
  parseMigrationArgs,
  runMigration,
  type LiveBatchRef,
  type LiveOrderDoc,
  type LivePaymentDoc,
} from "../scripts/migrate-legacy-orders-payments.js";

type AnyDoc = Record<string, unknown> & { _id: ObjectId | string };

class FakeCollection<T extends AnyDoc> {
  docs: T[];
  setCalls = 0;
  failOnSetCall?: number;
  failRollback = false;

  constructor(docs: T[]) {
    this.docs = docs;
  }

  async findAll(): Promise<T[]> {
    return this.docs;
  }

  private matches(doc: T, filter: Record<string, unknown>): boolean {
    for (const [key, condition] of Object.entries(filter)) {
      if (key === "$or") {
        const clauses = condition as Array<Record<string, unknown>>;
        if (!clauses.some((clause) => this.matches(doc, clause))) return false;
        continue;
      }
      const value = doc[key];
      if (condition !== null && typeof condition === "object" && "$exists" in (condition as object)) {
        const exists = value !== undefined;
        if ((condition as { $exists: boolean }).$exists !== exists) return false;
        continue;
      }
      if (condition instanceof ObjectId || value instanceof ObjectId) {
        if (String(value) !== String(condition)) return false;
        continue;
      }
      if (value !== condition) return false;
    }
    return true;
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const setClause = (update as { $set?: Record<string, unknown> }).$set;
    const unsetClause = (update as { $unset?: Record<string, unknown> }).$unset;

    if (setClause) {
      this.setCalls += 1;
      if (this.failOnSetCall === this.setCalls) {
        throw new Error("simulated write failure");
      }
    }
    if (unsetClause && this.failRollback) {
      return { matchedCount: 0, modifiedCount: 0 };
    }

    const doc = this.docs.find((d) => this.matches(d, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    const record = doc as Record<string, unknown>;
    if (setClause) {
      for (const [field, value] of Object.entries(setClause)) record[field] = value;
    }
    if (unsetClause) {
      for (const field of Object.keys(unsetClause)) delete record[field];
    }
    return { matchedCount: 1, modifiedCount: 1 };
  }
}

interface Fixture {
  orders: LiveOrderDoc[];
  payments: LivePaymentDoc[];
  batches: LiveBatchRef[];
  backupOrders: Array<Record<string, unknown>>;
  backupPayments: Array<Record<string, unknown>>;
  manifest: { database: string; orders: unknown[]; payments: unknown[] };
}

function makeFixture(): Fixture {
  const updatedAt = new Date("2026-12-24T00:00:00.000Z");
  const batchIds = [new ObjectId(), new ObjectId(), new ObjectId()];
  const userId = new ObjectId();

  const orders: LiveOrderDoc[] = [];
  const payments: LivePaymentDoc[] = [];
  for (let i = 0; i < 6; i += 1) {
    const orderId = new ObjectId();
    const totalAmount = 1260 + i * 100;
    orders.push({
      _id: orderId,
      batch: batchIds[i % batchIds.length],
      user: userId,
      quantityKg: 10,
      totalAmount,
      status: "paid",
      updatedAt,
    } as LiveOrderDoc);
    payments.push({
      _id: new ObjectId(),
      order: orderId,
      tranId: `KH-TEST-${i}`,
      gatewayValidationId: `VAL-${i}`,
      amount: totalAmount,
      currency: "BDT",
      status: "validated",
      validatedAt: updatedAt,
      user: userId,
      updatedAt,
    } as LivePaymentDoc);
  }

  return {
    orders,
    payments,
    batches: batchIds.map((_id) => ({ _id })),
    backupOrders: orders.map((o) => ({
      _id: String(o._id),
      batch: (o.batch as ObjectId).toString(),
      totalAmount: o.totalAmount,
      status: "paid",
    })),
    backupPayments: payments.map((p) => ({
      _id: String(p._id),
      order: (p.order as ObjectId).toString(),
      gatewayValidationId: p.gatewayValidationId,
      tranId: p.tranId,
      amount: p.amount,
      currency: "BDT",
      status: "validated",
    })),
    manifest: {
      database: EXPECTED_DATABASE,
      orders: orders.map((o) => ({ _id: String(o._id), status: "paid", paymentStatus: null })),
      payments: payments.map((p) => ({ _id: String(p._id), status: "validated" })),
    },
  };
}

function makeDeps(fixture: Fixture) {
  const orders = new FakeCollection<LiveOrderDoc>(fixture.orders);
  const payments = new FakeCollection<LivePaymentDoc>(fixture.payments);
  const batches = new FakeCollection<LiveBatchRef & AnyDoc>(fixture.batches as Array<LiveBatchRef & AnyDoc>);
  const writtenManifests: Array<{ path: string; contents: string }> = [];
  return {
    orders,
    payments,
    batches,
    writtenManifests,
    deps: {
      orders: orders as never,
      payments: payments as never,
      batches: batches as never,
      manifest: fixture.manifest,
      backupOrders: fixture.backupOrders,
      backupPayments: fixture.backupPayments,
      clusterHostname: "bazardor.example.mongodb.net",
      database: EXPECTED_DATABASE,
      rollbackOutPath: "/private/rollback-manifest.json",
      writeRollbackManifest: async (path: string, contents: string) => {
        writtenManifests.push({ path, contents });
      },
    },
  };
}

const APPLY = { apply: true, confirmTarget: EXPECTED_DATABASE };

test("dry-run plans all expected mappings and writes nothing", async () => {
  const fixture = makeFixture();
  const { orders, payments, deps } = makeDeps(fixture);

  const report = await runMigration(deps, { apply: false });

  assert.equal(report.applied, false);
  assert.deepEqual(report.planned, {
    paymentsStatus: 6,
    paymentsOrderId: 6,
    paymentsValId: 6,
    paymentsBatchId: 6,
    ordersBatchId: 6,
    ordersTranId: 6,
    ordersType: 6,
    ordersPaymentStatus: 6,
    ordersStatus: 6,
  });
  assert.deepEqual(report.alreadyDone, { orders: 0, payments: 0 });
  assert.equal(orders.setCalls + payments.setCalls, 0);
});

test("successful apply migrates legacy mappings, preserves legacy fields, invents nothing", async () => {
  const fixture = makeFixture();
  const before = new Map<string, Record<string, unknown>>();
  for (const doc of [...fixture.orders, ...fixture.payments]) {
    before.set(String(doc._id), { ...(doc as Record<string, unknown>) });
  }
  const { deps } = makeDeps(fixture);

  const report = await runMigration(deps, APPLY);
  assert.equal(report.applied, true);

  for (const order of fixture.orders) {
    const original = before.get(String(order._id)) as Record<string, unknown>;
    assert.equal(order.status, "confirmed");
    assert.equal(order.paymentStatus, "paid");
    assert.equal(String(order.batchId), String(order.batch));
    assert.equal(order.orderType, "normal");
    assert.equal(order.batch, original.batch, "legacy batch preserved");
    assert.equal(order.totalAmount, original.totalAmount);
    assert.equal((order.updatedAt as unknown as Date).getTime(), (original.updatedAt as Date).getTime());
    // Snapshot fields are deliberately NOT fabricated from current batch data.
    assert.equal("batchTitle" in order, false);
    assert.equal("cropName" in order, false);
  }
  for (const payment of fixture.payments) {
    const original = before.get(String(payment._id)) as Record<string, unknown>;
    assert.equal(payment.status, "VALID");
    assert.equal(String(payment.orderId), String(payment.order));
    assert.equal(payment.valId, payment.gatewayValidationId);
    assert.equal(payment.batchId !== undefined, true);
    assert.equal(payment.order, original.order, "legacy order preserved");
    assert.equal(payment.gatewayValidationId, original.gatewayValidationId);
    assert.equal(payment.tranId, original.tranId);
    assert.equal(payment.amount, original.amount);
    assert.equal("cardType" in payment, false, "cardType has no source and stays absent");
    assert.equal((payment.updatedAt as unknown as Date).getTime(), (original.updatedAt as Date).getTime());
  }
  // tranId copied onto each order matches its linked payment.
  const paymentById = new Map(fixture.payments.map((p) => [String(p.order), p]));
  for (const order of fixture.orders) {
    assert.equal(order.tranId, paymentById.get(String(order._id))?.tranId);
  }
});

test("current-schema records outside the manifest remain untouched", async () => {
  const fixture = makeFixture();
  const currentOrder: LiveOrderDoc = {
    _id: new ObjectId(),
    batchId: fixture.batches[0]._id,
    user: new ObjectId(),
    quantityKg: 5,
    totalAmount: 600,
    status: "pending",
    paymentStatus: "unpaid",
    tranId: "KH-CURRENT-1",
    orderType: "normal",
  } as LiveOrderDoc;
  const currentPayment: LivePaymentDoc = {
    _id: new ObjectId(),
    orderId: currentOrder._id,
    batchId: fixture.batches[0]._id,
    tranId: "KH-CURRENT-1",
    valId: "VAL-CURRENT",
    amount: 600,
    currency: "BDT",
    status: "initiated",
  } as LivePaymentDoc;
  fixture.orders.push(currentOrder);
  fixture.payments.push(currentPayment);
  const orderBefore = { ...(currentOrder as Record<string, unknown>) };
  const paymentBefore = { ...(currentPayment as Record<string, unknown>) };
  const { deps } = makeDeps(fixture);

  const report = await runMigration(deps, APPLY);
  assert.equal(report.applied, true);
  assert.deepEqual(currentOrder as Record<string, unknown>, orderBefore);
  assert.deepEqual(currentPayment as Record<string, unknown>, paymentBefore);
});

test("conflicting canonical references abort before any write", async () => {
  const orderConflict = makeFixture();
  // A real but different batch id: reaches the conflict check (not the resolve check).
  (orderConflict.orders[0] as Record<string, unknown>).batchId = orderConflict.batches[1]._id;
  await assert.rejects(
    runMigration(makeDeps(orderConflict).deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /conflicting batchId/.test(error.message),
  );

  const paymentConflict = makeFixture();
  (paymentConflict.payments[0] as Record<string, unknown>).orderId = new ObjectId();
  await assert.rejects(
    runMigration(makeDeps(paymentConflict).deps, APPLY),
    (error: unknown) =>
      error instanceof OrdersPaymentsPreflightError && /exactly 1|conflicting orderId/.test(error.message),
  );
});

test("unknown statuses abort before any write", async () => {
  const fixture = makeFixture();
  (fixture.orders[0] as Record<string, unknown>).status = "weird-status";
  await assert.rejects(
    runMigration(makeDeps(fixture).deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /unexpected\/partial status/.test(error.message),
  );
});

test("duplicate transaction IDs abort before any write", async () => {
  const fixture = makeFixture();
  fixture.payments[1].tranId = fixture.payments[0].tranId;
  fixture.backupPayments[1].tranId = fixture.payments[1].tranId;
  await assert.rejects(
    runMigration(makeDeps(fixture).deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /Duplicate tranId/.test(error.message),
  );
});

test("missing payment and multiple payments per order abort", async () => {
  const missing = makeFixture();
  missing.payments = missing.payments.slice(1);
  missing.manifest.payments = missing.manifest.payments.slice(1);
  missing.backupPayments = missing.backupPayments.slice(1);
  // manifest still lists 6 orders but only 5 payments remain -> linkage/count abort
  const missingDeps = makeDeps(missing);
  await assert.rejects(
    runMigration(missingDeps.deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError,
  );

  const multiple = makeFixture();
  (multiple.payments as LivePaymentDoc[]).push({
    _id: new ObjectId(),
    orderId: multiple.orders[0]._id,
    tranId: "KH-EXTRA-1",
    valId: "VAL-EXTRA",
    batchId: multiple.batches[0]._id,
    amount: multiple.orders[0].totalAmount,
    currency: "BDT",
    status: "VALID",
  } as LivePaymentDoc);
  await assert.rejects(
    runMigration(makeDeps(multiple).deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /exactly 1/.test(error.message),
  );
});

test("amount mismatch aborts before any write", async () => {
  const fixture = makeFixture();
  fixture.payments[0].amount = Number(fixture.payments[0].amount) + 1;
  fixture.backupPayments[0].amount = fixture.payments[0].amount;
  await assert.rejects(
    runMigration(makeDeps(fixture).deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /amount does not match/.test(error.message),
  );
});

test("backup mismatch and wrong database/cluster abort before writes", async () => {
  const drifted = makeFixture();
  drifted.backupPayments[0].gatewayValidationId = "VAL-DRIFTED";
  const driftedDeps = makeDeps(drifted);
  await assert.rejects(
    runMigration(driftedDeps.deps, APPLY),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /drifted from backup/.test(error.message),
  );
  assert.equal(driftedDeps.orders.setCalls + driftedDeps.payments.setCalls, 0);

  const fixture = makeFixture();
  const { deps } = makeDeps(fixture);
  await assert.rejects(
    runMigration({ ...deps, database: "other_db" }, { apply: false }),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /only ever targets/.test(error.message),
  );
  await assert.rejects(
    runMigration({ ...deps, clusterHostname: "wrong.example.net" }, { apply: false }),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /BazarDor/.test(error.message),
  );
});

test("idempotent rerun plans zero writes and reports already-done counts", async () => {
  const fixture = makeFixture();
  const { orders, payments, deps } = makeDeps(fixture);

  await runMigration(deps, APPLY);
  const callsAfterFirst = orders.setCalls + payments.setCalls;
  const snapshot = JSON.stringify(fixture.orders) + JSON.stringify(fixture.payments);

  const second = await runMigration(deps, APPLY);
  assert.equal(second.applied, true);
  assert.deepEqual(second.planned, {
    paymentsStatus: 0,
    paymentsOrderId: 0,
    paymentsValId: 0,
    paymentsBatchId: 0,
    ordersBatchId: 0,
    ordersTranId: 0,
    ordersType: 0,
    ordersPaymentStatus: 0,
    ordersStatus: 0,
  });
  assert.deepEqual(second.alreadyDone, { orders: 6, payments: 6 });
  assert.equal(orders.setCalls + payments.setCalls, callsAfterFirst);
  assert.equal(JSON.stringify(fixture.orders) + JSON.stringify(fixture.payments), snapshot);
});

test("partial failure rolls back to the exact pre-migration state", async () => {
  const fixture = makeFixture();
  const beforeOrders = JSON.stringify(fixture.orders);
  const beforePayments = JSON.stringify(fixture.payments);
  const { orders, deps } = makeDeps(fixture);
  // Orders ops run batchId, tranId, orderType, paymentStatus, status per order:
  // fail on the status op of the 3rd order (2 full orders = 10 calls, +5th = 15th... status is call 15? batch/tran/type/paystatus/status = calls 11-15)
  orders.failOnSetCall = 15;

  await assert.rejects(
    runMigration(deps, APPLY),
    (error: unknown) =>
      error instanceof OrdersPaymentsApplyError && error.rolledBack === true && /rolled back/i.test(error.message),
  );
  assert.equal(JSON.stringify(fixture.orders), beforeOrders);
  assert.equal(JSON.stringify(fixture.payments), beforePayments);
});

test("rollback failure is reported distinctly", async () => {
  const fixture = makeFixture();
  const { orders, deps } = makeDeps(fixture);
  orders.failOnSetCall = 3;
  orders.failRollback = true;

  await assert.rejects(
    runMigration(deps, APPLY),
    (error: unknown) =>
      error instanceof OrdersPaymentsApplyError && error.rolledBack === false && /ROLLBACK INCOMPLETE/.test(error.message),
  );
});

test("apply writes the rollback manifest before any document update", async () => {
  const fixture = makeFixture();
  const { payments, deps, writtenManifests } = makeDeps(fixture);

  await runMigration(deps, APPLY);

  assert.equal(writtenManifests.length, 1);
  assert.equal(writtenManifests[0]?.path, "/private/rollback-manifest.json");
  const parsed = JSON.parse(writtenManifests[0]?.contents ?? "{}") as {
    orders: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
  };
  assert.equal(parsed.orders.length, 6);
  assert.equal(parsed.payments.length, 6);
  assert.equal(parsed.orders.every((o) => o.status === "paid" && o.paymentStatus === null), true);
  assert.equal(parsed.payments.every((p) => p.status === "validated"), true);
  assert.equal(payments.setCalls, 24);
});

test("rollback manifest write failure aborts before any document write", async () => {
  const fixture = makeFixture();
  const { orders, payments, deps } = makeDeps(fixture);
  const failingDeps = {
    ...deps,
    writeRollbackManifest: async () => {
      throw new Error("simulated manifest write failure");
    },
  };

  await assert.rejects(runMigration(failingDeps, APPLY), /simulated manifest write failure/);
  assert.equal(orders.setCalls + payments.setCalls, 0);
});

test("apply requires exact confirmation; CLI parsing enforces backups and rollback-out", async () => {
  const fixture = makeFixture();
  const { orders, payments, deps } = makeDeps(fixture);
  await assert.rejects(
    runMigration(deps, { apply: true }),
    (error: unknown) => error instanceof OrdersPaymentsPreflightError && /confirm-target/.test(error.message),
  );
  assert.equal(orders.setCalls + payments.setCalls, 0);

  const defaults = parseMigrationArgs(["--orders-backup", "o.json", "--payments-backup", "p.json", "--manifest", "m.json"]);
  assert.equal(defaults.apply, false);
  assert.equal(defaults.database, EXPECTED_DATABASE);
  assert.equal(defaults.manifestPath, "m.json");
  assert.equal(defaults.rollbackOutPath, undefined);

  assert.throws(() => parseMigrationArgs([]), /required/);
  assert.throws(
    () =>
      parseMigrationArgs([
        "--apply",
        "--confirm-target=test",
        "--manifest",
        "m.json",
        "--orders-backup",
        "o.json",
        "--payments-backup",
        "p.json",
      ]),
    /rollback-out/,
  );
  assert.throws(() => parseMigrationArgs(["--database=other"]), /Refusing database/);
  assert.throws(() => parseMigrationArgs(["--nope"]), /Unknown argument/);
});
