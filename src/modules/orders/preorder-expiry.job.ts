import {
  processExpiredPreorderAllocations,
  type PreorderExpirySweepSummary,
} from "./preorder.service.js";

/**
 * Sweep cadence. The interval is only a trigger: all allocation state lives
 * in MongoDB, so restarts and missed ticks never lose work - the next sweep
 * finds every overdue allocation.
 */
export const PREORDER_EXPIRY_INTERVAL_MS = 60_000;

export interface PreorderExpiryJobOptions {
  intervalMs?: number;
  runImmediately?: boolean;
  process?: (now?: Date) => Promise<PreorderExpirySweepSummary>;
  logger?: Pick<Console, "error">;
}

/**
 * Starts the periodic preorder expiry sweep and returns a stop function.
 *
 * Reliability: the sweep is database-driven and idempotent, so it is safe to
 * run in every server instance and to rerun after a restart. A per-process
 * guard prevents overlapping sweeps, and compare-and-swap claims in the
 * allocation service make cross-instance concurrency release each allocation
 * exactly once. Errors are logged by name only (never connection details or
 * document contents) and never crash the process.
 */
export function startPreorderExpiryJob(options: PreorderExpiryJobOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? PREORDER_EXPIRY_INTERVAL_MS;
  const process = options.process ?? processExpiredPreorderAllocations;
  const logger = options.logger ?? console;
  let running = false;

  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await process();
    } catch (error) {
      logger.error(
        `Preorder expiry sweep failed: ${error instanceof Error ? error.name : "UnknownError"}`,
      );
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  if (options.runImmediately ?? true) {
    void tick();
  }

  return () => clearInterval(timer);
}
