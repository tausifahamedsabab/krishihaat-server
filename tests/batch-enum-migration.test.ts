import assert from "node:assert/strict";
import { test } from "node:test";

import { ObjectId } from "mongodb";

import {
  EXPECTED_DATABASE,
  LEGACY_STATUS_MAPPING,
  MigrationApplyError,
  MigrationPreflightError,
  parseMigrationArgs,
  runMigration,
  validateManifestBatches,
  type ManifestBatch,
  type MigrationCollection,
} from "../scripts/migrate-legacy-batch-enums.js";

interface FakeDoc {
  _id: ObjectId;
  status: string;
  totalKg: number;
  availableKg: number;
  updatedAt: Date;
}

function makeManifest(): ManifestBatch[] {
  const entries: ManifestBatch[] = [];
  for (const group of LEGACY_STATUS_MAPPING) {
    for (let i = 0; i < group.expected; i += 1) {
      entries.push({ _id: new ObjectId().toString(), status: group.from });
    }
  }
  return entries;
}

function makeLiveDocs(manifest: ManifestBatch[]): FakeDoc[] {
  const updatedAt = new Date("2026-12-24T00:00:00.000Z");
  return manifest.map((entry) => ({
    _id: new ObjectId(entry._id),
    status: entry.status,
    totalKg: 1000,
    availableKg: 500,
    updatedAt,
  }));
}

class FakeCollection implements MigrationCollection {
  readonly docs: FakeDoc[];
  failOnTargetStatus?: string;
  failRollback = false;
  updateCalls = 0;

  constructor(docs: FakeDoc[]) {
    this.docs = docs;
  }

  async find(): Promise<FakeDoc[]> {
    return this.docs;
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    this.updateCalls += 1;
    const setClause = (update as { $set: Record<string, unknown> }).$set;
    const targetStatus = setClause.status as string;
    const filterStatus = filter.status as string | undefined;
    // Direction distinguishes the phases: apply writes lowercase targets,
    // rollback writes the capitalized legacy values back.
    const isRollback = ["Open", "Dispatched", "Delivered", "Cancelled"].includes(targetStatus);

    if (this.failOnTargetStatus === targetStatus && !isRollback) {
      throw new Error(`simulated write failure for ${targetStatus}`);
    }
    if (isRollback && this.failRollback) {
      return { matchedCount: 0, modifiedCount: 0 };
    }

    const idFilter = (filter._id as { $in: ObjectId[] }).$in;
    const idSet = new Set(idFilter.map((id) => String(id)));
    let matched = 0;
    let modified = 0;
    for (const doc of this.docs) {
      if (!idSet.has(String(doc._id))) continue;
      if (filterStatus !== undefined && doc.status !== filterStatus) continue;
      matched += 1;
      if (doc.status !== targetStatus) {
        doc.status = targetStatus;
        modified += 1;
      }
    }
    return { matchedCount: matched, modifiedCount: modified };
  }
}

function statusesById(docs: FakeDoc[]): Map<string, string> {
  return new Map(docs.map((d) => [String(d._id), d.status]));
}

test("successful dry-run plans all four groups and writes nothing", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  const collection = new FakeCollection(docs);

  const report = await runMigration({ collection, manifestBatches: manifest, apply: false });

  assert.equal(report.applied, false);
  assert.equal(report.database, EXPECTED_DATABASE);
  assert.equal(report.totalDocuments, 14);
  assert.deepEqual(report.groups, [
    { from: "Open", to: "open", count: 10 },
    { from: "Dispatched", to: "dispatched", count: 1 },
    { from: "Delivered", to: "delivered", count: 2 },
    { from: "Cancelled", to: "cancelled", count: 1 },
  ]);
  assert.equal(collection.updateCalls, 0);
  for (const doc of docs) {
    assert.equal(doc.status, manifest.find((m) => m._id === String(doc._id))?.status);
  }
});

test("incorrect status counts in the manifest abort before any write", async () => {
  const manifest = makeManifest().slice(0, -1); // one Cancelled short
  const docs = makeLiveDocs(makeManifest());
  const collection = new FakeCollection(docs);

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) => error instanceof MigrationPreflightError && /count mismatch|expected/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});

test("missing manifest IDs abort before any write", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest).slice(0, -1); // last batch absent live
  const collection = new FakeCollection(docs);

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) => error instanceof MigrationPreflightError && /missing from the live database/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});

test("unexpected legacy batch IDs abort before any write", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  docs.push({
    _id: new ObjectId(),
    status: "Open",
    totalKg: 10,
    availableKg: 10,
    updatedAt: new Date(),
  });
  const collection = new FakeCollection(docs);

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) => error instanceof MigrationPreflightError && /not present in the rollback manifest/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});

test("already-migrated records abort in preflight (idempotency protection)", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  docs[0].status = "open"; // simulate a second run after a successful apply
  const collection = new FakeCollection(docs);

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) => error instanceof MigrationPreflightError && /already migrated/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});

test("duplicate manifest IDs are rejected", () => {
  const manifest = makeManifest();
  const duplicated = [...manifest];
  duplicated[duplicated.length - 1] = { ...duplicated[0] };
  assert.throws(
    () => validateManifestBatches(duplicated),
    (error: unknown) => error instanceof MigrationPreflightError && /duplicate/.test(error.message),
  );
});

test("apply mode without the exact confirm-target refuses to write", async () => {
  const manifest = makeManifest();
  const collection = new FakeCollection(makeLiveDocs(manifest));

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true }),
    (error: unknown) => error instanceof MigrationPreflightError && /confirm-target/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});

test("successful apply changes only status fields and verifies targets", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  const before = new Map(docs.map((d) => [String(d._id), { ...d }]));
  const collection = new FakeCollection(docs);

  const report = await runMigration({
    collection,
    manifestBatches: manifest,
    apply: true,
    confirmTarget: EXPECTED_DATABASE,
  });

  assert.equal(report.applied, true);
  const after = statusesById(docs);
  for (const entry of manifest) {
    const group = LEGACY_STATUS_MAPPING.find((g) => g.from === entry.status);
    assert.equal(after.get(entry._id), group?.to);
  }
  for (const doc of docs) {
    const original = before.get(String(doc._id));
    assert.equal(doc.totalKg, original?.totalKg);
    assert.equal(doc.availableKg, original?.availableKg);
    assert.equal(doc.updatedAt.getTime(), original?.updatedAt.getTime());
  }

  // Second run: preflight must refuse (already migrated), changing nothing.
  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) => error instanceof MigrationPreflightError && /already migrated/.test(error.message),
  );
  assert.equal(statusesById(docs).get(manifest[0]._id), "open");
});

test("partial migration failure rolls back already-modified groups", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  const collection = new FakeCollection(docs);
  collection.failOnTargetStatus = "delivered"; // Open + Dispatched succeed, then failure

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) =>
      error instanceof MigrationApplyError && error.rolledBack === true && /rolled back/i.test(error.message),
  );

  const after = statusesById(docs);
  for (const entry of manifest) {
    assert.equal(after.get(entry._id), entry.status, "every document back at its legacy status");
  }
});

test("rollback failure is reported distinctly from a clean rollback", async () => {
  const manifest = makeManifest();
  const docs = makeLiveDocs(manifest);
  const collection = new FakeCollection(docs);
  collection.failOnTargetStatus = "delivered";
  collection.failRollback = true;

  await assert.rejects(
    runMigration({ collection, manifestBatches: manifest, apply: true, confirmTarget: EXPECTED_DATABASE }),
    (error: unknown) =>
      error instanceof MigrationApplyError && error.rolledBack === false && /ROLLBACK INCOMPLETE/.test(error.message),
  );
});

test("CLI parsing defaults to dry-run and requires explicit confirmation to apply", () => {
  assert.deepEqual(parseMigrationArgs([]), { apply: false, database: EXPECTED_DATABASE });
  assert.equal(parseMigrationArgs(["--apply", "--confirm-target=test"]).apply, true);
  assert.equal(parseMigrationArgs(["--confirm-target", "test", "--manifest", "x.json"]).manifestPath, "x.json");
  assert.throws(() => parseMigrationArgs(["--apply"]), /confirm-target/);
  assert.throws(() => parseMigrationArgs(["--database=production"]), /Refusing database/);
  assert.throws(() => parseMigrationArgs(["--bogus"]), /Unknown argument/);
});

test("manifest from a different database is rejected", async () => {
  const manifest = makeManifest();
  const collection = new FakeCollection(makeLiveDocs(manifest));
  await assert.rejects(
    runMigration({
      collection,
      manifestBatches: manifest,
      manifestDatabase: "some_other_db",
      apply: false,
    }),
    (error: unknown) => error instanceof MigrationPreflightError && /manifest was taken from/.test(error.message),
  );
  assert.equal(collection.updateCalls, 0);
});
