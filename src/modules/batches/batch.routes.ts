import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyOperator } from "../../common/middleware/roles.js";
import {
  createBatch,
  getBatchOrders,
  getMine,
  getPublicBatch,
  getStats,
  listMine,
  listPublic,
  removeBatch,
  updateBatch,
  updateBatchStatus,
} from "./batch.controller.js";

export const batchesRouter = Router();

// Public marketplace (no auth)
batchesRouter.get("/", listPublic);

// Operator-owned (authenticated + verified via middleware order below)
batchesRouter.get("/stats", verifyToken, verifyOperator, getStats);
batchesRouter.get("/mine", verifyToken, verifyOperator, listMine);
batchesRouter.post("/", verifyToken, verifyOperator, createBatch);
batchesRouter.get("/mine/:id", verifyToken, verifyOperator, getMine);
batchesRouter.patch("/:id/status", verifyToken, verifyOperator, updateBatchStatus);
batchesRouter.patch("/:id", verifyToken, verifyOperator, updateBatch);
batchesRouter.delete("/:id", verifyToken, verifyOperator, removeBatch);
batchesRouter.get("/:id/orders", verifyToken, verifyOperator, getBatchOrders);

// Public detail (registered last so /mine and /stats win)
batchesRouter.get("/:id", getPublicBatch);
