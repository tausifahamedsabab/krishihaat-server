import { timingSafeEqual } from "node:crypto";

import type { NextFunction, Request, Response } from "express";

import { env } from "../../config/env.js";
import {
  processExpiredPreorderAllocations,
  type PreorderExpirySweepSummary,
} from "./preorder.service.js";

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`. */
function hasValidCronSecret(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const expectedBuffer = Buffer.from(`Bearer ${expected}`);
  const providedBuffer = Buffer.from(provided);
  return (
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

export interface PreorderExpiryCronOptions {
  /** Defaults to env.cronSecret; tests may inject their own value. */
  secret?: string;
  /** Defaults to the real sweep; tests may inject a stub. */
  process?: (now?: Date) => Promise<PreorderExpirySweepSummary>;
}

/**
 * Vercel Cron entry point for the 24h preorder allocation expiry.
 *
 * Vercel sends `Authorization: Bearer <CRON_SECRET>` when the CRON_SECRET
 * environment variable is configured, so the endpoint never processes
 * anything without it (503 when unconfigured, 401 when unauthorized).
 * The sweep is DB-driven and idempotent: repeated or overlapping cron runs
 * release each allocation exactly once via compare-and-swap claims.
 */
export function createPreorderExpiryCronHandler(options: PreorderExpiryCronOptions = {}) {
  return async function handlePreorderExpiryCron(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const secret = options.secret ?? env.cronSecret;
      if (!secret) {
        res.status(503).json({ success: false, message: "Cron processing is not configured." });
        return;
      }
      if (!hasValidCronSecret(req.get("authorization"), secret)) {
        res.status(401).json({ success: false, message: "Unauthorized" });
        return;
      }

      const summary = await (options.process ?? processExpiredPreorderAllocations)();
      res.status(200).json({ success: true, data: summary });
    } catch (error) {
      next(error);
    }
  };
}
