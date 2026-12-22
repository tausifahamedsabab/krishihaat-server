import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SEED_BATCHES,
  SEED_CROPS,
  SEED_PAID_ORDERS,
  SEED_USERS,
} from "../scripts/seed-data.js";

test("seed data meets assignment minimums", () => {
  assert.ok(SEED_CROPS.length >= 8);
  assert.ok(SEED_USERS.filter((user) => user.role === "operator" && user.isVerified).length >= 2);
  assert.ok(SEED_BATCHES.length >= 10);
  assert.ok(SEED_PAID_ORDERS.length >= 1);
});

test("seed crops have unique normalized names", () => {
  const names = SEED_CROPS.map((crop) => crop.name.trim().toLowerCase().replace(/\s+/g, " "));
  assert.equal(new Set(names).size, names.length);
});

test("seed batches cover open, sold-out, dispatched and delivered states", () => {
  const statuses = new Set(SEED_BATCHES.map((batch) => batch.status));
  assert.ok(statuses.has("Open"));
  assert.ok(statuses.has("Dispatched"));
  assert.ok(statuses.has("Delivered"));
  assert.ok(SEED_BATCHES.some((batch) => batch.status === "Open" && batch.availableKg === 0));
});

test("seed paid orders never exceed sold quantity per batch", () => {
  const soldByTitle = new Map<string, number>();
  for (const batch of SEED_BATCHES) {
    soldByTitle.set(batch.title, batch.totalKg - batch.availableKg);
  }

  const paidByTitle = new Map<string, number>();
  for (const order of SEED_PAID_ORDERS) {
    paidByTitle.set(order.batchTitle, (paidByTitle.get(order.batchTitle) ?? 0) + order.quantityKg);
  }

  for (const [title, quantity] of paidByTitle) {
    assert.ok(soldByTitle.has(title), `paid order references unknown batch ${title}`);
    assert.ok(quantity <= (soldByTitle.get(title) ?? 0), `${title}: paid ${quantity}kg exceeds sold ${soldByTitle.get(title)}kg`);
  }
});

test("seed tranIds are unique", () => {
  const tranIds = SEED_PAID_ORDERS.map((order) => order.tranId);
  assert.equal(new Set(tranIds).size, tranIds.length);
});
