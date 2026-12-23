import assert from "node:assert/strict";
import { test } from "node:test";

import { ObjectId } from "mongodb";

import {
  BackfillApplyError,
  BackfillPreflightError,
  EXPECTED_DATABASE,
  parseBackfillArgs,
  parseBackupArray,
  runBackfill,
  type BackupBatchDoc,
  type BackupCropDoc,
  type LiveBatchDoc,
  type LiveCropDoc,
} from "../scripts/migrate-legacy-image-fields.js";

interface Fixture {
  crops: LiveCropDoc[];
  batches: LiveBatchDoc[];
  backupCrops: BackupCropDoc[];
  backupBatches: BackupBatchDoc[];
  assetPaths: Set<string>;
}

function makeFixture(): Fixture {
  const updatedAt = new Date("2026-12-24T00:00:00.000Z");
  const crops: LiveCropDoc[] = [];
  const cropIds: ObjectId[] = [];
  const assetPaths = new Set<string>();

  for (let i = 0; i < 13; i += 1) {
    const id = new ObjectId();
    cropIds.push(id);
    const imageUrl = `/images/design/crop-${i}.webp`;
    assetPaths.add(imageUrl);
    crops.push({
      _id: id,
      name: `Crop ${i}`,
      imageUrl,
      totalKg: 100,
      updatedAt,
    } as LiveCropDoc);
  }

  const batches: LiveBatchDoc[] = [];
  for (let i = 0; i < 14; i += 1) {
    const imageUrl = `/images/design/batch-${i}.webp`;
    assetPaths.add(imageUrl);
    batches.push({
      _id: new ObjectId(),
      title: `Batch ${i}`,
      status: "open",
      imageUrl,
      crop: cropIds[i % cropIds.length],
      totalKg: 1000,
      availableKg: 500,
      updatedAt,
    } as LiveBatchDoc);
  }

  return {
    crops,
    batches,
    backupCrops: crops.map((c) => ({ _id: c._id, imageUrl: c.imageUrl })),
    backupBatches: batches.map((b) => ({ _id: b._id, imageUrl: b.imageUrl, crop: b.crop })),
    assetPaths,
  };
}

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

function makeDeps(fixture: Fixture) {
  const crops = new FakeCollection<LiveCropDoc>(fixture.crops);
  const batches = new FakeCollection<LiveBatchDoc>(fixture.batches);
  return {
    crops,
    batches,
    deps: {
      crops: crops as never,
      batches: batches as never,
      backupCrops: fixture.backupCrops,
      backupBatches: fixture.backupBatches,
      assetExists: (p: string) => fixture.assetPaths.has(p),
      clusterHostname: "bazardor.example.mongodb.net",
      database: EXPECTED_DATABASE,
    },
  };
}

const APPLY = { apply: true, confirmTarget: EXPECTED_DATABASE };

test("dry-run plans exactly 13 crops.image, 14 batches.image and 14 batches.cropId, writing nothing", async () => {
  const fixture = makeFixture();
  const { deps } = makeDeps(fixture);

  const report = await runBackfill(deps, { apply: false });

  assert.equal(report.applied, false);
  assert.deepEqual(report.planned, { cropsImage: 13, batchesImage: 14, batchesCropId: 14 });
  assert.deepEqual(report.alreadyDone, { cropsImage: 0, batchesImage: 0, batchesCropId: 0 });
  assert.equal(fixture.crops.every((c) => !("image" in c)), true);
  assert.equal(fixture.batches.every((b) => !("image" in b) && !("cropId" in b)), true);
});

test("missing source imageUrl aborts preflight", async () => {
  const fixture = makeFixture();
  delete fixture.crops[0].imageUrl;
  delete (fixture.backupCrops[0] as unknown as Record<string, unknown>).imageUrl;
  const { deps } = makeDeps(fixture);

  await assert.rejects(
    runBackfill(deps, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /missing or not a string/.test(error.message),
  );
});

test("existing destination equal to source is skipped; a different destination aborts", async () => {
  const fixture = makeFixture();
  (fixture.crops[0] as Record<string, unknown>).image = fixture.crops[0].imageUrl;
  const first = makeDeps(fixture);
  const plan = await runBackfill(first.deps, { apply: false });
  assert.equal(plan.planned.cropsImage, 12);
  assert.equal(plan.alreadyDone.cropsImage, 1);

  const conflict = makeFixture();
  (conflict.crops[0] as Record<string, unknown>).image = "/images/design/someone-elses.webp";
  conflict.assetPaths.add("/images/design/someone-elses.webp");
  const second = makeDeps(conflict);
  await assert.rejects(
    runBackfill(second.deps, APPLY),
    (error: unknown) => error instanceof BackfillPreflightError && /Refusing to overwrite/.test(error.message),
  );
});

test("invalid image paths abort (external URL, traversal, missing asset)", async () => {
  const external = makeFixture();
  external.crops[0].imageUrl = "https://evil.example/x.webp";
  external.backupCrops[0].imageUrl = "https://evil.example/x.webp";
  await assert.rejects(
    runBackfill(makeDeps(external).deps, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /not a safe site-relative/.test(error.message),
  );

  const missingAsset = makeFixture();
  missingAsset.crops[0].imageUrl = "/images/design/does-not-exist.webp";
  missingAsset.backupCrops[0].imageUrl = "/images/design/does-not-exist.webp";
  await assert.rejects(
    runBackfill(makeDeps(missingAsset).deps, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /not found in client assets/.test(error.message),
  );

  const traversal = makeFixture();
  traversal.batches[0].imageUrl = "/images/../secret.webp";
  traversal.backupBatches[0].imageUrl = "/images/../secret.webp";
  await assert.rejects(
    runBackfill(makeDeps(traversal).deps, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /not a safe site-relative/.test(error.message),
  );
});

test("invalid crop references abort", async () => {
  const fixture = makeFixture();
  const orphan = new ObjectId();
  (fixture.batches[0] as Record<string, unknown>).crop = orphan;
  (fixture.backupBatches[0] as unknown as Record<string, unknown>).crop = orphan;
  await assert.rejects(
    runBackfill(makeDeps(fixture).deps, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /does not resolve/.test(error.message),
  );
});

test("wrong database or cluster aborts before writes", async () => {
  const fixture = makeFixture();
  const { crops, batches, deps } = makeDeps(fixture);
  await assert.rejects(
    runBackfill({ ...deps, database: "production" }, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /only ever targets/.test(error.message),
  );
  await assert.rejects(
    runBackfill({ ...deps, clusterHostname: "other-cluster.example.net" }, { apply: false }),
    (error: unknown) => error instanceof BackfillPreflightError && /BazarDor/.test(error.message),
  );
  assert.equal(crops.setCalls + batches.setCalls, 0);
});

test("backup mismatch aborts (source drift and missing backup document)", async () => {
  const drifted = makeFixture();
  drifted.backupCrops[0].imageUrl = "/images/design/crop-999.webp";
  drifted.assetPaths.add("/images/design/crop-999.webp");
  await assert.rejects(
    runBackfill(makeDeps(drifted).deps, APPLY),
    (error: unknown) => error instanceof BackfillPreflightError && /drifted from backup/.test(error.message),
  );

  const missing = makeFixture();
  missing.backupBatches[0] = { _id: new ObjectId().toString(), imageUrl: "/images/design/batch-0.webp", crop: missing.backupBatches[0].crop };
  await assert.rejects(
    runBackfill(makeDeps(missing).deps, APPLY),
    (error: unknown) => error instanceof BackfillPreflightError && /missing from the verified backup/.test(error.message),
  );
});

test("successful apply adds only the three destination fields, preserving everything else", async () => {
  const fixture = makeFixture();
  const before = new Map<string, Record<string, unknown>>();
  for (const doc of [...fixture.crops, ...fixture.batches]) {
    before.set(String(doc._id), { ...(doc as Record<string, unknown>) });
  }
  const { deps } = makeDeps(fixture);

  const report = await runBackfill(deps, APPLY);
  assert.equal(report.applied, true);
  assert.deepEqual(report.planned, { cropsImage: 13, batchesImage: 14, batchesCropId: 14 });

  for (const crop of fixture.crops) {
    const original = before.get(String(crop._id)) as Record<string, unknown>;
    assert.equal(crop.image, crop.imageUrl);
    assert.equal(crop.imageUrl, original.imageUrl);
    assert.equal((crop as unknown as { updatedAt: Date }).updatedAt.getTime(), (original.updatedAt as Date).getTime());
    assert.deepEqual(
      Object.keys(crop).sort(),
      [...Object.keys(original), "image"].sort(),
    );
  }
  for (const batch of fixture.batches) {
    const original = before.get(String(batch._id)) as Record<string, unknown>;
    assert.equal(batch.image, batch.imageUrl);
    assert.equal(String(batch.cropId), String(batch.crop));
    assert.equal(batch.imageUrl, original.imageUrl);
    assert.equal(String(batch.crop), String(original.crop));
    assert.equal(batch.totalKg, original.totalKg);
    assert.equal(batch.availableKg, original.availableKg);
    assert.equal((batch as unknown as { updatedAt: Date }).updatedAt.getTime(), (original.updatedAt as Date).getTime());
    assert.deepEqual(
      Object.keys(batch).sort(),
      [...Object.keys(original), "image", "cropId"].sort(),
    );
  }
});

test("second apply is idempotent: zero planned, zero written, data unchanged", async () => {
  const fixture = makeFixture();
  const { crops, batches, deps } = makeDeps(fixture);

  await runBackfill(deps, APPLY);
  const callsAfterFirst = crops.setCalls + batches.setCalls;

  const second = await runBackfill(deps, APPLY);
  assert.equal(second.applied, true);
  assert.deepEqual(second.planned, { cropsImage: 0, batchesImage: 0, batchesCropId: 0 });
  assert.deepEqual(second.alreadyDone, { cropsImage: 13, batchesImage: 14, batchesCropId: 14 });
  assert.equal(crops.setCalls + batches.setCalls, callsAfterFirst);
});

test("partial failure rolls back added fields; rollback failure is reported distinctly", async () => {
  const fixture = makeFixture();
  const { crops, deps } = makeDeps(fixture);
  crops.failOnSetCall = 5; // fail during crops.image writes

  await assert.rejects(
    runBackfill(deps, APPLY),
    (error: unknown) =>
      error instanceof BackfillApplyError && error.rolledBack === true && /rolled back/i.test(error.message),
  );
  assert.equal(fixture.crops.every((c) => !("image" in c)), true);
  assert.equal(fixture.batches.every((b) => !("image" in b) && !("cropId" in b)), true);

  const failing = makeFixture();
  const second = makeDeps(failing);
  second.crops.failOnSetCall = 3;
  second.crops.failRollback = true;
  await assert.rejects(
    runBackfill(second.deps, APPLY),
    (error: unknown) =>
      error instanceof BackfillApplyError && error.rolledBack === false && /ROLLBACK INCOMPLETE/.test(error.message),
  );
});

test("apply requires the exact production confirmation", async () => {
  const fixture = makeFixture();
  const { crops, batches, deps } = makeDeps(fixture);
  await assert.rejects(
    runBackfill(deps, { apply: true }),
    (error: unknown) => error instanceof BackfillPreflightError && /confirm-target/.test(error.message),
  );
  assert.equal(crops.setCalls + batches.setCalls, 0);
});

test("Extended JSON backups parse back with ObjectId instances (production backup format)", () => {
  const id = new ObjectId();
  const text = JSON.stringify([{ _id: { $oid: String(id) }, imageUrl: "/images/design/x.webp" }]);
  const parsed = parseBackupArray(text) as Array<Record<string, unknown>>;
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]._id instanceof ObjectId, true);
  assert.equal(String(parsed[0]._id), String(id));
  assert.throws(() => parseBackupArray('{"not":"an array"}'), /does not contain a JSON array/);
});

test("CLI parsing: dry-run default, backup paths and confirm-target enforced", () => {
  const defaults = parseBackfillArgs(["--crops-backup", "c.json", "--batches-backup", "b.json"], "/srv/scripts");
  assert.equal(defaults.apply, false);
  assert.equal(defaults.database, EXPECTED_DATABASE);
  assert.throws(() => parseBackfillArgs([], "/srv/scripts"), /Both .* required/);

  const full = parseBackfillArgs(
    ["--apply", "--confirm-target=test", "--crops-backup", "c.json", "--batches-backup=b.json"],
    "/srv/scripts",
  );
  assert.equal(full.apply, true);
  assert.equal(full.cropsBackupPath, "c.json");
  assert.equal(full.batchesBackupPath, "b.json");

  assert.throws(() => parseBackfillArgs(["--apply"], "/srv/scripts"), /confirm-target/);
  assert.throws(() => parseBackfillArgs(["--crops-backup", "c.json"], "/srv/scripts"), /Both .* required/);
  assert.throws(() => parseBackfillArgs(["--database=other"], "/srv/scripts"), /Refusing database/);
  assert.throws(() => parseBackfillArgs(["--nope"], "/srv/scripts"), /Unknown argument/);
});
