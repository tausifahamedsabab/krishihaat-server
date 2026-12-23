import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { ObjectId } from "mongodb";

import { env } from "../src/config/env.js";
import { connectDatabase, disconnectDatabase } from "../src/config/db.js";

/**
 * Legacy batch-enum migration (production data repair, one-shot).
 *
 * Production batches were seeded before the status enum was renamed to the
 * PDF lowercase values, so 14 documents still carry capitalized statuses
 * (Open/Dispatched/Delivered/Cancelled) that the current API never matches.
 * This script moves exactly those manifest-listed documents to the lowercase
 * values. It does NOT touch orders, payments, users, crops, stock quantities,
 * images, or any other field, and it never deletes documents.
 *
 * Safety model:
 * - Default mode is a read-only dry-run. Writes require BOTH `--apply` and
 *   `--confirm-target=test` (the expected database name, exactly).
 * - The database is selected explicitly by name (`client.db("test")` via
 *   Mongoose's connection) — there is no fallback to a URI-default database.
 * - Every write is guarded by the exact manifest IDs **and** their original
 *   legacy status values. Preflight re-verifies counts, IDs and statuses
 *   immediately before writing; any drift aborts before writes.
 * - If a write fails part-way, already-modified groups are rolled back with
 *   guarded updates (manifest IDs + new lowercase status → legacy status).
 * - Re-running after a successful migration aborts in preflight
 *   ("already migrated"), so the script is idempotent-safe: it can never
 *   double-apply.
 * - Nothing here runs automatically at deployment or startup. It must be
 *   invoked manually with tsx after explicit human approval.
 *
 * Dry-run (read-only):
 *   npm run migrate:legacy-batch-enums -- --manifest E:\path\to\rollback-manifest.json
 *
 * Apply (requires separate explicit approval, see DEPLOYMENT.md):
 *   npm run migrate:legacy-batch-enums -- --apply --confirm-target=test --manifest E:\path\to\rollback-manifest.json
 *
 * Required environment: MONGODB_URI (same variable the server uses).
 * The manifest is a private Phase 1 artifact (outside git) listing every
 * affected batch as `{ _id, status }`; it is never committed.
 *
 * Rollback (manual, if ever needed after a verified apply): for each group,
 * `updateMany({_id:{$in:[manifest ids]}, status:"<lowercase>"},
 * {$set:{status:"<Legacy>"}})` — the guarded inverse of the apply updates.
 * Full document values also remain in the private backup taken before the
 * migration.
 */

export const EXPECTED_DATABASE = "test";

export const LEGACY_STATUS_MAPPING = [
  { from: "Open", to: "open", expected: 10 },
  { from: "Dispatched", to: "dispatched", expected: 1 },
  { from: "Delivered", to: "delivered", expected: 2 },
  { from: "Cancelled", to: "cancelled", expected: 1 },
] as const;

export type LegacyStatus = (typeof LEGACY_STATUS_MAPPING)[number]["from"];
export type TargetStatus = (typeof LEGACY_STATUS_MAPPING)[number]["to"];

const LEGACY_STATUSES: readonly string[] = LEGACY_STATUS_MAPPING.map((m) => m.from);

export interface ManifestBatch {
  _id: string;
  status: string;
}

export interface MigrationGroup {
  from: LegacyStatus;
  to: TargetStatus;
  ids: ObjectId[];
  expected: number;
}

export interface LiveBatchDoc {
  _id: ObjectId | string;
  status: string;
}

export interface MigrationCollection {
  find(filter: Record<string, unknown>): Promise<LiveBatchDoc[]>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
}

export interface MigrationReport {
  applied: boolean;
  database: string;
  totalDocuments: number;
  groups: Array<{ from: string; to: string; count: number }>;
  rolledBack?: boolean;
}

export interface MigrationOptions {
  collection: MigrationCollection;
  manifestBatches: ManifestBatch[];
  manifestDatabase?: string;
  apply: boolean;
  confirmTarget?: string;
  database?: string;
}

export class MigrationPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationPreflightError";
  }
}

export class MigrationApplyError extends Error {
  readonly rolledBack: boolean;

  constructor(message: string, rolledBack: boolean) {
    super(message);
    this.name = "MigrationApplyError";
    this.rolledBack = rolledBack;
  }
}

export function validateManifestBatches(manifestBatches: unknown): ManifestBatch[] {
  if (!Array.isArray(manifestBatches)) {
    throw new MigrationPreflightError("Rollback manifest has no batches array.");
  }

  const seen = new Set<string>();
  const batches: ManifestBatch[] = [];
  for (const entry of manifestBatches) {
    const record = entry as Partial<ManifestBatch> | null;
    const id = typeof record?._id === "string" ? record._id : "";
    const status = typeof record?.status === "string" ? record.status : "";
    if (!ObjectId.isValid(id)) {
      throw new MigrationPreflightError(`Rollback manifest contains an invalid batch id: ${id || "<empty>"}`);
    }
    if (!LEGACY_STATUSES.includes(status)) {
      throw new MigrationPreflightError(`Rollback manifest batch ${id} has unexpected status "${status}".`);
    }
    if (seen.has(id)) {
      throw new MigrationPreflightError(`Rollback manifest contains duplicate batch id ${id}.`);
    }
    seen.add(id);
    batches.push({ _id: id, status });
  }

  for (const group of LEGACY_STATUS_MAPPING) {
    const count = batches.filter((b) => b.status === group.from).length;
    if (count !== group.expected) {
      throw new MigrationPreflightError(
        `Rollback manifest count mismatch for "${group.from}": expected ${group.expected}, found ${count}.`,
      );
    }
  }

  return batches;
}

export function planMigration(manifestBatches: ManifestBatch[], liveBatches: LiveBatchDoc[]): MigrationGroup[] {
  const liveById = new Map<string, LiveBatchDoc>();
  for (const doc of liveBatches) {
    const id = String(doc._id);
    if (liveById.has(id)) {
      throw new MigrationPreflightError(`Live data contains duplicate batch id ${id}.`);
    }
    liveById.set(id, doc);
  }

  // Every manifest document must exist exactly once with its original status.
  // A lowercase status here means the record was already migrated (or touched
  // by someone else) — abort rather than guess.
  for (const entry of manifestBatches) {
    const live = liveById.get(entry._id);
    if (!live) {
      throw new MigrationPreflightError(`Manifest batch ${entry._id} is missing from the live database.`);
    }
    if (live.status !== entry.status) {
      throw new MigrationPreflightError(
        `Batch ${entry._id} status drift: manifest "${entry.status}", live "${live.status}". ` +
          "Aborting: already migrated or externally changed.",
      );
    }
  }

  // No *additional* legacy-status documents may exist outside the manifest.
  const manifestIds = new Set(manifestBatches.map((b) => b._id));
  const unexpectedLegacy = liveBatches.filter(
    (doc) => LEGACY_STATUSES.includes(doc.status) && !manifestIds.has(String(doc._id)),
  );
  if (unexpectedLegacy.length > 0) {
    throw new MigrationPreflightError(
      `Found ${unexpectedLegacy.length} legacy-status batch(es) not present in the rollback manifest. Aborting.`,
    );
  }

  const groups: MigrationGroup[] = LEGACY_STATUS_MAPPING.map((group) => ({
    from: group.from,
    to: group.to,
    ids: manifestBatches.filter((b) => b.status === group.from).map((b) => new ObjectId(b._id)),
    expected: group.expected,
  }));

  for (const group of groups) {
    if (group.ids.length !== group.expected) {
      throw new MigrationPreflightError(
        `Planned count mismatch for "${group.from}": expected ${group.expected}, planned ${group.ids.length}.`,
      );
    }
  }

  return groups;
}

async function rollbackGroups(
  collection: MigrationCollection,
  completed: MigrationGroup[],
): Promise<boolean> {
  let ok = true;
  for (const group of completed) {
    try {
      const result = await collection.updateMany(
        { _id: { $in: group.ids }, status: group.to },
        { $set: { status: group.from } },
      );
      if (result.matchedCount !== group.expected || result.modifiedCount !== group.expected) {
        ok = false;
      }
    } catch {
      ok = false;
    }
  }
  return ok;
}

export async function runMigration(options: MigrationOptions): Promise<MigrationReport> {
  const database = options.database ?? EXPECTED_DATABASE;
  if (database !== EXPECTED_DATABASE) {
    throw new MigrationPreflightError(
      `Refusing to run against database "${database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (options.manifestDatabase !== undefined && options.manifestDatabase !== EXPECTED_DATABASE) {
    throw new MigrationPreflightError(
      `Rollback manifest was taken from database "${options.manifestDatabase}", expected "${EXPECTED_DATABASE}". Aborting.`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new MigrationPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }

  const manifestBatches = validateManifestBatches(options.manifestBatches);

  // Preflight reads (also repeated immediately before writes in apply mode).
  const liveBatches = await options.collection.find({});
  const groups = planMigration(manifestBatches, liveBatches);

  const report: MigrationReport = {
    applied: false,
    database,
    totalDocuments: groups.reduce((sum, g) => sum + g.expected, 0),
    groups: groups.map((g) => ({ from: g.from, to: g.to, count: g.expected })),
  };

  if (!options.apply) {
    return report;
  }

  const completed: MigrationGroup[] = [];
  try {
    for (const group of groups) {
      const result = await options.collection.updateMany(
        { _id: { $in: group.ids }, status: group.from },
        { $set: { status: group.to } },
      );
      if (result.matchedCount !== group.expected || result.modifiedCount !== group.expected) {
        throw new Error(
          `Guarded update for "${group.from}" matched ${result.matchedCount}/modified ${result.modifiedCount}, expected ${group.expected}.`,
        );
      }
      completed.push(group);
    }
  } catch (applyError) {
    const rolledBack = await rollbackGroups(options.collection, completed);
    const reason = applyError instanceof Error ? applyError.message : "unknown write failure";
    throw new MigrationApplyError(
      `Migration failed part-way (${reason}). ` +
        (rolledBack
          ? "Already-modified documents were rolled back to their legacy statuses."
          : "ROLLBACK INCOMPLETE - inspect the database against the rollback manifest before doing anything else."),
      rolledBack,
    );
  }

  // Post-apply verification: manifest documents now carry the target values.
  const after = await options.collection.find({});
  const afterById = new Map(after.map((doc) => [String(doc._id), doc.status]));
  for (const group of groups) {
    for (const id of group.ids) {
      if (afterById.get(String(id)) !== group.to) {
        // The writes reported success but verification disagrees: treat as a
        // failed migration and roll everything back.
        const rolledBack = await rollbackGroups(options.collection, groups);
        throw new MigrationApplyError(
          `Post-apply verification failed for batch ${String(id)} (expected "${group.to}"). ` +
            (rolledBack ? "All groups were rolled back." : "ROLLBACK INCOMPLETE - inspect before proceeding."),
          rolledBack,
        );
      }
    }
  }

  report.applied = true;
  return report;
}

export interface MigrationCliOptions {
  apply: boolean;
  confirmTarget?: string;
  manifestPath?: string;
  database: string;
}

export function parseMigrationArgs(argv: string[]): MigrationCliOptions {
  const options: MigrationCliOptions = { apply: false, database: EXPECTED_DATABASE };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.apply = false;
    } else if (arg === "--apply") {
      options.apply = true;
    } else if (arg === "--confirm-target" || arg.startsWith("--confirm-target=")) {
      options.confirmTarget = arg.includes("=") ? arg.split("=")[1] : argv[++i];
    } else if (arg === "--manifest" || arg.startsWith("--manifest=")) {
      options.manifestPath = arg.includes("=") ? arg.split("=")[1] : argv[++i];
    } else if (arg === "--database" || arg.startsWith("--database=")) {
      options.database = arg.includes("=") ? arg.split("=")[1] : argv[++i];
    } else {
      throw new MigrationPreflightError(`Unknown argument "${arg}".`);
    }
  }

  if (options.database !== EXPECTED_DATABASE) {
    throw new MigrationPreflightError(
      `Refusing database "${options.database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new MigrationPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }

  return options;
}

async function main(): Promise<void> {
  const cli = parseMigrationArgs(process.argv.slice(2));

  const manifestPath = cli.manifestPath ?? process.env.ROLLBACK_MANIFEST_PATH;
  if (!manifestPath) {
    throw new MigrationPreflightError(
      "No rollback manifest path given. Pass --manifest <path> (outside git) to the private Phase 1 manifest.",
    );
  }

  const manifestRaw = JSON.parse(await readFile(manifestPath, "utf8")) as {
    database?: string;
    batches?: unknown;
  };
  if (!Array.isArray(manifestRaw.batches)) {
    throw new MigrationPreflightError("Rollback manifest has no batches array.");
  }

  if (!env.mongodbUri) {
    throw new Error("MONGODB_URI is not configured in the server environment.");
  }

  await connectDatabase();
  try {
    const mongoose = (await import("mongoose")).default;
    const db = mongoose.connection.db;
    if (!db || db.databaseName !== EXPECTED_DATABASE) {
      throw new MigrationPreflightError(
        `Connected database is "${db?.databaseName ?? "<none>"}", expected "${EXPECTED_DATABASE}". Aborting.`,
      );
    }

    const collection: MigrationCollection = {
      async find(filter) {
        return (await db.collection("batches").find(filter).toArray()) as unknown as LiveBatchDoc[];
      },
      async updateMany(filter, update) {
        return db.collection("batches").updateMany(filter, update);
      },
    };

    const report = await runMigration({
      collection,
      manifestBatches: manifestRaw.batches as ManifestBatch[],
      manifestDatabase: manifestRaw.database,
      apply: cli.apply,
      confirmTarget: cli.confirmTarget,
      database: cli.database,
    });

    console.log(`Database: ${report.database}`);
    console.log(`Mode: ${report.applied ? "APPLY" : "DRY-RUN (no writes)"}`);
    for (const group of report.groups) {
      console.log(`Planned: ${group.from} -> ${group.to} (${group.count} documents)`);
    }
    console.log(`Affected documents: ${report.totalDocuments}`);
    if (report.applied) {
      console.log("Migration applied and verified. Original values remain in the rollback manifest.");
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
