import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  SEED_BATCHES,
  SEED_CROPS,
  SEED_PAID_ORDERS,
  SEED_USERS,
} from "../scripts/seed-data.js";

test("seed script is idempotent and never drops or deletes collections", () => {
  const source = readFileSync(new URL("../scripts/seed.ts", import.meta.url), "utf8");
  // Upserts and existence checks key the reseed; destructive operations would
  // break the "safe to run twice" requirement.
  assert.equal(/\.drop(Database|Collection)?\s*\(/.test(source), false, "seed must not drop");
  assert.equal(/deleteMany\s*\(/.test(source), false, "seed must not bulk-delete");
  assert.ok(source.includes("upsert: true"));
  assert.ok(source.includes("Seed complete."));
});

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
  assert.ok(statuses.has("open"));
  assert.ok(statuses.has("dispatched"));
  assert.ok(statuses.has("delivered"));
  assert.ok(SEED_BATCHES.some((batch) => batch.status === "open" && batch.availableKg === 0));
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

test("every seeded batch belongs to an existing verified demo operator", () => {
  const operatorByEmail = new Map(
    SEED_USERS.filter((user) => user.role === "operator").map((user) => [user.email, user]),
  );

  for (const batch of SEED_BATCHES) {
    const operator = operatorByEmail.get(batch.operatorEmail);
    assert.ok(operator, `${batch.title}: operator ${batch.operatorEmail} is not a seeded operator`);
    assert.equal(operator?.role, "operator");
    assert.equal(operator?.isVerified, true, `${batch.title}: operator must be verified`);
  }
});

test("all demo accounts are fictional @krishihaat.demo identities", () => {
  for (const user of SEED_USERS) {
    assert.match(user.email, /@krishihaat\.demo$/);
  }
});

test("seed users and crops are unique (safe idempotent reseeding)", () => {
  const emails = SEED_USERS.map((user) => user.email);
  assert.equal(new Set(emails).size, emails.length);

  const cropNames = SEED_CROPS.map((crop) => crop.name.trim().toLowerCase());
  assert.equal(new Set(cropNames).size, cropNames.length);

  const batchTitles = SEED_BATCHES.map((batch) => batch.title);
  assert.equal(new Set(batchTitles).size, batchTitles.length, "batch titles key the idempotent seed");
});

test("each crop maps to its own appropriate image (never the potato photo for non-potato crops)", () => {
  const expectedImageByCrop: Record<string, string> = {
    "Organic Potato": "/images/design/munshiganj-potatoes.webp",
    Radish: "/images/design/radish-illustration.webp",
    Cabbage: "/images/design/cabbage-illustration.webp",
    Cauliflower: "/images/design/cauliflower-illustration.webp",
    Carrot: "/images/design/carrot-illustration.webp",
  };

  for (const [cropName, expectedImage] of Object.entries(expectedImageByCrop)) {
    const matchingBatches = SEED_BATCHES.filter((batch) => batch.cropName === cropName);
    assert.ok(matchingBatches.length > 0, `${cropName} has no seeded batch`);
    for (const batch of matchingBatches) {
      assert.equal(batch.image, expectedImage, `${batch.title} must use ${expectedImage}`);
    }
  }

  const potatoImage = expectedImageByCrop["Organic Potato"];
  for (const batch of SEED_BATCHES) {
    if (batch.cropName !== "Organic Potato" && batch.image) {
      assert.notEqual(batch.image, potatoImage, `${batch.title} must not reuse the potato image`);
    }
  }

  const uniqueImages = new Set(
    Object.values(expectedImageByCrop).map((image) => image),
  );
  assert.equal(uniqueImages.size, Object.keys(expectedImageByCrop).length);
});
