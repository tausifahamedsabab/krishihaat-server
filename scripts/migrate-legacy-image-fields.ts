import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BSON, ObjectId } from "mongodb";

import { connectDatabase, disconnectDatabase } from "../src/config/db.js";
import { env } from "../src/config/env.js";

/**
 * Additive legacy-field backfill (production data repair, one-shot).
 *
 * Production crops/batches were seeded before the schema alignment renamed
 * `imageUrl` -> `image` and `crop` -> `cropId`. The values are all present
 * under the legacy names; this script copies them into the current fields:
 *
 *   crops.image        := crops.imageUrl    (13 documents)
 *   batches.image      := batches.imageUrl  (14 documents)
 *   batches.cropId     := batches.crop      (14 documents)
 *
 * Safety model (mirrors migrate-legacy-batch-enums.ts):
 * - Dry-run by default. Writes require BOTH `--apply` and
 *   `--confirm-target=test`.
 * - Explicit verified backup paths are required for both collections
 *   (--crops-backup, --batches-backup; private files outside git). Live
 *   source values must match the backups exactly, or the run aborts.
 * - The database is selected explicitly (`test`); the cluster hostname must
 *   contain `bazardor`. There is no fallback database.
 * - Additive only: a destination field is written only when it is currently
 *   missing/null/empty. An existing destination with a *different* value
 *   aborts the run; an existing destination equal to the source is counted
 *   as already-done (this is what makes a second run modify zero documents).
 * - Legacy fields are never removed or modified. `updatedAt` is never
 *   touched (raw driver updates). Orders/payments/users/season/stock are
 *   never touched. Nothing is deleted.
 * - Every image source value must be a site-relative `/images/...` path
 *   whose file exists in the client assets; anything else aborts.
 * - Every batch `crop` reference must resolve to a live crop document.
 * - If a write fails part-way, guarded rollback removes only the fields
 *   this run added (filter: id + destination equals the copied value).
 * - Never runs automatically at deployment or startup; manual invocation
 *   with tsx after explicit approval only.
 *
 * Dry-run (read-only):
 *   npm run migrate:legacy-image-fields -- --crops-backup <path> --batches-backup <path>
 *
 * Apply (separate explicit approval required):
 *   npm run migrate:legacy-image-fields -- --apply --confirm-target=test --crops-backup <path> --batches-backup <path>
 *
 * Required environment: MONGODB_URI. Rollback: re-running is unnecessary;
 * undoing an apply means `$unset`-ing the three destination fields on the
 * manifest/backup IDs below (guarded by destination == source value) — the
 * automated rollback path in this script does exactly that on failure.
 */

export const EXPECTED_DATABASE = "test";
export const EXPECTED_CLUSTER_MARKER = "bazardor";

export const EXPECTED_COUNTS = {
  crops: 13,
  batches: 14,
} as const;

export interface BackupCropDoc {
  _id: ObjectId | string;
  imageUrl?: unknown;
}

export interface BackupBatchDoc {
  _id: ObjectId | string;
  imageUrl?: unknown;
  crop?: unknown;
}

export interface LiveCropDoc {
  _id: ObjectId | string;
  image?: unknown;
  imageUrl?: unknown;
  [key: string]: unknown;
}

export interface LiveBatchDoc {
  _id: ObjectId | string;
  image?: unknown;
  imageUrl?: unknown;
  cropId?: unknown;
  crop?: unknown;
  [key: string]: unknown;
}

export interface BackfillCollection<T> {
  findAll(): Promise<T[]>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
}

export interface BackfillDeps {
  crops: BackfillCollection<LiveCropDoc>;
  batches: BackfillCollection<LiveBatchDoc>;
  backupCrops: BackupCropDoc[];
  backupBatches: BackupBatchDoc[];
  assetExists: (siteRelativePath: string) => boolean;
  clusterHostname: string;
  database: string;
}

export interface BackfillPlanItem {
  collection: "crops" | "batches";
  id: string;
  field: string;
  sourceField: string;
  value: unknown;
}

export interface BackfillReport {
  applied: boolean;
  database: string;
  planned: Record<"cropsImage" | "batchesImage" | "batchesCropId", number>;
  alreadyDone: Record<"cropsImage" | "batchesImage" | "batchesCropId", number>;
  rolledBack?: boolean;
}

export class BackfillPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackfillPreflightError";
  }
}

export class BackfillApplyError extends Error {
  readonly rolledBack: boolean;

  constructor(message: string, rolledBack: boolean) {
    super(message);
    this.name = "BackfillApplyError";
    this.rolledBack = rolledBack;
  }
}

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId || b instanceof ObjectId) return String(a) === String(b);
  return a === b;
}

/** Validates a legacy image value and that the asset exists in the client. */
export function assertValidImagePath(value: unknown, assetExists: (p: string) => boolean, context: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new BackfillPreflightError(`${context}: image source is missing or not a string.`);
  }
  const path = value.trim();
  if (!path.startsWith("/images/") || path.includes("..") || path.includes("\\") || /:\/\//.test(path)) {
    throw new BackfillPreflightError(`${context}: image source "${path}" is not a safe site-relative /images/ path.`);
  }
  if (!assetExists(path)) {
    throw new BackfillPreflightError(`${context}: image asset ${path} not found in client assets.`);
  }
  return path;
}

function indexById<T extends { _id: ObjectId | string }>(docs: T[], label: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const doc of docs) {
    const id = String(doc._id);
    if (!ObjectId.isValid(id)) {
      throw new BackfillPreflightError(`${label} contains an invalid _id: ${id}`);
    }
    if (map.has(id)) {
      throw new BackfillPreflightError(`${label} contains duplicate _id ${id}.`);
    }
    map.set(id, doc);
  }
  return map;
}

export interface BuiltPlan {
  cropsImage: BackfillPlanItem[];
  batchesImage: BackfillPlanItem[];
  batchesCropId: BackfillPlanItem[];
  alreadyDone: BackfillReport["alreadyDone"];
}

export function buildBackfillPlan(
  liveCrops: LiveCropDoc[],
  liveBatches: LiveBatchDoc[],
  backupCrops: BackupCropDoc[],
  backupBatches: BackupBatchDoc[],
  assetExists: (p: string) => boolean,
): BuiltPlan {
  if (liveCrops.length !== EXPECTED_COUNTS.crops) {
    throw new BackfillPreflightError(
      `Expected exactly ${EXPECTED_COUNTS.crops} crops, found ${liveCrops.length}. Aborting.`,
    );
  }
  if (liveBatches.length !== EXPECTED_COUNTS.batches) {
    throw new BackfillPreflightError(
      `Expected exactly ${EXPECTED_COUNTS.batches} batches, found ${liveBatches.length}. Aborting.`,
    );
  }
  if (backupCrops.length !== EXPECTED_COUNTS.crops || backupBatches.length !== EXPECTED_COUNTS.batches) {
    throw new BackfillPreflightError(
      `Backup counts differ from expected (${backupCrops.length} crops, ${backupBatches.length} batches). Aborting.`,
    );
  }

  indexById(liveCrops, "live crops"); // duplicate/invalid-id validation
  const backupCropById = indexById(backupCrops, "backup crops");
  indexById(liveBatches, "live batches"); // duplicate/invalid-id validation
  const backupBatchById = indexById(backupBatches, "backup batches");

  const plan: BuiltPlan = {
    cropsImage: [],
    batchesImage: [],
    batchesCropId: [],
    alreadyDone: { cropsImage: 0, batchesImage: 0, batchesCropId: 0 },
  };

  const planField = (
    dest: BackfillPlanItem[],
    alreadyKey: keyof BackfillReport["alreadyDone"],
    collection: "crops" | "batches",
    live: Record<string, unknown>,
    backupDoc: Record<string, unknown> | undefined,
    sourceField: string,
    destField: string,
    validate: (value: unknown, context: string) => unknown,
  ) => {
    const id = String(live._id);
    if (!backupDoc) {
      throw new BackfillPreflightError(`${collection} document ${id} is missing from the verified backup.`);
    }
    const liveValue = live[sourceField];
    const backupValue = backupDoc[sourceField];
    if (!sameValue(liveValue, backupValue)) {
      throw new BackfillPreflightError(
        `${collection} ${id} ${sourceField} drifted from backup (live != backup). Aborting.`,
      );
    }
    const value = validate(liveValue, `${collection} ${id}`);
    const existing = live[destField];
    if (isEmptyValue(existing)) {
      dest.push({ collection, id, field: destField, sourceField, value });
    } else if (sameValue(existing, value)) {
      plan.alreadyDone[alreadyKey] += 1;
    } else {
      throw new BackfillPreflightError(
        `${collection} ${id} already has a different ${destField} value than its ${sourceField}. Refusing to overwrite.`,
      );
    }
  };

  for (const live of liveCrops) {
    planField(
      plan.cropsImage,
      "cropsImage",
      "crops",
      live as Record<string, unknown>,
      backupCropById.get(String(live._id)) as unknown as Record<string, unknown> | undefined,
      "imageUrl",
      "image",
      (v, ctx) => assertValidImagePath(v, assetExists, ctx),
    );
  }

  const liveCropIds = new Set(liveCrops.map((c) => String(c._id)));
  for (const live of liveBatches) {
    planField(
      plan.batchesImage,
      "batchesImage",
      "batches",
      live as Record<string, unknown>,
      backupBatchById.get(String(live._id)) as unknown as Record<string, unknown> | undefined,
      "imageUrl",
      "image",
      (v, ctx) => assertValidImagePath(v, assetExists, ctx),
    );
    planField(
      plan.batchesCropId,
      "batchesCropId",
      "batches",
      live as Record<string, unknown>,
      backupBatchById.get(String(live._id)) as unknown as Record<string, unknown> | undefined,
      "crop",
      "cropId",
      (v, ctx) => {
        if (v === undefined || v === null || !ObjectId.isValid(String(v))) {
          throw new BackfillPreflightError(`${ctx}: legacy crop reference is invalid.`);
        }
        if (!liveCropIds.has(String(v))) {
          throw new BackfillPreflightError(`${ctx}: legacy crop reference ${String(v)} does not resolve to a crop.`);
        }
        return v instanceof ObjectId ? v : new ObjectId(String(v));
      },
    );
  }

  return plan;
}

async function applyItems(
  deps: BackfillDeps,
  items: BackfillPlanItem[],
  completed: BackfillPlanItem[],
): Promise<void> {
  for (const item of items) {
    const collection = item.collection === "crops" ? deps.crops : deps.batches;
    const emptyDest = {
      $or: [
        { [item.field]: { $exists: false } },
        { [item.field]: null },
        { [item.field]: "" },
      ],
    };
    const result = await collection.updateOne(
      { _id: new ObjectId(item.id), ...emptyDest },
      { $set: { [item.field]: item.value } },
    );
    if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
      throw new Error(
        `Guarded update failed for ${item.collection} ${item.id} (${item.field}): matched ${result.matchedCount}, modified ${result.modifiedCount}.`,
      );
    }
    completed.push(item);
  }
}

async function rollbackItems(deps: BackfillDeps, items: BackfillPlanItem[]): Promise<boolean> {
  let ok = true;
  for (const item of items) {
    const collection = item.collection === "crops" ? deps.crops : deps.batches;
    try {
      const result = await collection.updateOne(
        { _id: new ObjectId(item.id), [item.field]: item.value },
        { $unset: { [item.field]: "" } },
      );
      if (result.matchedCount !== 1 || result.modifiedCount !== 1) ok = false;
    } catch {
      ok = false;
    }
  }
  return ok;
}

export async function runBackfill(
  deps: BackfillDeps,
  options: { apply: boolean; confirmTarget?: string },
): Promise<BackfillReport> {
  if (deps.database !== EXPECTED_DATABASE) {
    throw new BackfillPreflightError(
      `Refusing to run against database "${deps.database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (!deps.clusterHostname.toLowerCase().includes(EXPECTED_CLUSTER_MARKER)) {
    throw new BackfillPreflightError(
      `Refusing to run: cluster hostname "${deps.clusterHostname}" does not match the expected BazarDor cluster.`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new BackfillPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }

  const [liveCrops, liveBatches] = await Promise.all([deps.crops.findAll(), deps.batches.findAll()]);
  const plan = buildBackfillPlan(liveCrops, liveBatches, deps.backupCrops, deps.backupBatches, deps.assetExists);

  const report: BackfillReport = {
    applied: false,
    database: deps.database,
    planned: {
      cropsImage: plan.cropsImage.length,
      batchesImage: plan.batchesImage.length,
      batchesCropId: plan.batchesCropId.length,
    },
    alreadyDone: plan.alreadyDone,
  };

  if (!options.apply) {
    return report;
  }

  const allItems = [...plan.cropsImage, ...plan.batchesImage, ...plan.batchesCropId];
  const completed: BackfillPlanItem[] = [];
  try {
    await applyItems(deps, allItems, completed);
  } catch (applyError) {
    const rolledBack = await rollbackItems(deps, completed);
    const reason = applyError instanceof Error ? applyError.message : "unknown write failure";
    throw new BackfillApplyError(
      `Backfill failed part-way (${reason}). ` +
        (rolledBack
          ? "Fields added by this run were rolled back."
          : "ROLLBACK INCOMPLETE - inspect the database against the backups before doing anything else."),
      rolledBack,
    );
  }

  report.applied = true;
  return report;
}

export interface BackfillCliOptions {
  apply: boolean;
  confirmTarget?: string;
  cropsBackupPath?: string;
  batchesBackupPath?: string;
  assetsDirectory: string;
  database: string;
}

export function parseBackfillArgs(argv: string[], scriptDir: string): BackfillCliOptions {
  const options: BackfillCliOptions = {
    apply: false,
    assetsDirectory: join(scriptDir, "..", "..", "client", "public"),
    database: EXPECTED_DATABASE,
  };

  const takeValue = (arg: string, indexRef: { i: number }): string => {
    if (arg.includes("=")) return arg.slice(arg.indexOf("=") + 1);
    const next = argv[indexRef.i + 1];
    if (next === undefined) throw new BackfillPreflightError(`Argument ${arg} requires a value.`);
    indexRef.i += 1;
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const indexRef = { i };
    if (arg === "--dry-run") options.apply = false;
    else if (arg === "--apply") options.apply = true;
    else if (arg === "--confirm-target" || arg.startsWith("--confirm-target=")) options.confirmTarget = takeValue(arg, indexRef);
    else if (arg === "--crops-backup" || arg.startsWith("--crops-backup=")) options.cropsBackupPath = takeValue(arg, indexRef);
    else if (arg === "--batches-backup" || arg.startsWith("--batches-backup=")) options.batchesBackupPath = takeValue(arg, indexRef);
    else if (arg === "--assets-dir" || arg.startsWith("--assets-dir=")) options.assetsDirectory = takeValue(arg, indexRef);
    else if (arg === "--database" || arg.startsWith("--database=")) options.database = takeValue(arg, indexRef);
    else throw new BackfillPreflightError(`Unknown argument "${arg}".`);
    i = indexRef.i;
  }

  if (options.database !== EXPECTED_DATABASE) {
    throw new BackfillPreflightError(
      `Refusing database "${options.database}": this script only ever targets "${EXPECTED_DATABASE}".`,
    );
  }
  if (options.apply && options.confirmTarget !== EXPECTED_DATABASE) {
    throw new BackfillPreflightError(
      `Apply mode requires --confirm-target=${EXPECTED_DATABASE} (exactly). Refusing to write.`,
    );
  }
  if (!options.cropsBackupPath || !options.batchesBackupPath) {
    throw new BackfillPreflightError(
      "Both --crops-backup <path> and --batches-backup <path> are required (verified private backups, outside git).",
    );
  }

  return options;
}

/** Parses a backup file's Extended JSON text into documents (BSON types restored). */
export function parseBackupArray(text: string): unknown[] {
  const parsed = BSON.EJSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new BackfillPreflightError("Backup file does not contain a JSON array.");
  }
  return parsed;
}

async function loadBackupArray(path: string): Promise<unknown[]> {
  // Backups are Extended JSON (BSON types preserved): plain JSON.parse would
  // leave {"$oid": ...} wrappers instead of ObjectId instances.
  try {
    return parseBackupArray(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof BackfillPreflightError) {
      throw new BackfillPreflightError(`Backup file ${path}: ${error.message}`);
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const scriptDir = fileURLToPath(new URL(".", import.meta.url));
  const cli = parseBackfillArgs(process.argv.slice(2), scriptDir);

  if (!env.mongodbUri) {
    throw new Error("MONGODB_URI is not configured in the server environment.");
  }
  const clusterHostname = new URL(env.mongodbUri).hostname;
  if (!clusterHostname.toLowerCase().includes(EXPECTED_CLUSTER_MARKER)) {
    throw new BackfillPreflightError(
      `Cluster hostname "${clusterHostname}" does not match the expected BazarDor cluster. Aborting.`,
    );
  }

  const [backupCrops, backupBatches] = await Promise.all([
    loadBackupArray(cli.cropsBackupPath as string),
    loadBackupArray(cli.batchesBackupPath as string),
  ]);

  await connectDatabase();
  try {
    const mongoose = (await import("mongoose")).default;
    const db = mongoose.connection.db;
    if (!db || db.databaseName !== EXPECTED_DATABASE) {
      throw new BackfillPreflightError(
        `Connected database is "${db?.databaseName ?? "<none>"}", expected "${EXPECTED_DATABASE}". Aborting.`,
      );
    }

    const wrap = <T>(name: string): BackfillCollection<T> => ({
      async findAll() {
        return (await db.collection(name).find({}).toArray()) as unknown as T[];
      },
      async updateOne(filter, update) {
        return db.collection(name).updateOne(filter, update);
      },
    });

    const report = await runBackfill(
      {
        crops: wrap<LiveCropDoc>("crops"),
        batches: wrap<LiveBatchDoc>("batches"),
        backupCrops: backupCrops as BackupCropDoc[],
        backupBatches: backupBatches as BackupBatchDoc[],
        assetExists: (p) => existsSync(join(cli.assetsDirectory, p)),
        clusterHostname,
        database: cli.database,
      },
      { apply: cli.apply, confirmTarget: cli.confirmTarget },
    );

    console.log(`Cluster: ${clusterHostname}`);
    console.log(`Database: ${report.database}`);
    console.log(`Mode: ${report.applied ? "APPLY" : "DRY-RUN (no writes)"}`);
    console.log(`Planned: crops.image=${report.planned.cropsImage} batches.image=${report.planned.batchesImage} batches.cropId=${report.planned.batchesCropId}`);
    console.log(
      `Already populated (skipped): cropsImage=${report.alreadyDone.cropsImage} batchesImage=${report.alreadyDone.batchesImage} batchesCropId=${report.alreadyDone.batchesCropId}`,
    );
    if (report.applied) {
      console.log("Backfill applied and verified. Legacy fields are preserved; rollback uses the guarded $unset path in this script.");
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
    console.error(`Backfill aborted: ${message}`);
    process.exit(1);
  });
}
