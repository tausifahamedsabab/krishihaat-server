import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin, verifyOperator, verifyOperatorOrAdmin } from "../../common/middleware/roles.js";
import {
  addStockArrival,
  createBatch,
  getAdminBatch,
  getBatchOrders,
  getMine,
  getPublicBatch,
  getStats,
  listAdmin,
  listMine,
  listPublic,
  removeBatch,
  updateAdminBatchStatus,
  updateBatch,
  updateBatchStatus,
} from "./batch.controller.js";

// Operator stats (PDF API table: GET /api/operator/stats), mounted at
// /api/operator by app.ts.
export const operatorRouter = Router();
operatorRouter.get("/stats", verifyToken, verifyOperator, getStats);

export const batchesRouter = Router();

// Public marketplace (no auth). PDF query contract:
// ?search=&category=&district=&sort=price-asc|price-desc|harvest-asc&page=&limit=
// (legacy q / harvestDate:asc / pricePerKg:* are still accepted).
batchesRouter.get("/", listPublic);

// Operator-owned (authenticated + verified via middleware order below)
batchesRouter.get("/mine", verifyToken, verifyOperator, listMine);
batchesRouter.post("/", verifyToken, verifyOperator, createBatch);
batchesRouter.get("/mine/:id", verifyToken, verifyOperator, getMine);
batchesRouter.patch("/:id/status", verifyToken, verifyOperator, updateBatchStatus);
// Stock arrival: own batch (operator) or any batch (admin); never public.
batchesRouter.post("/:id/stock-arrivals", verifyToken, verifyOperatorOrAdmin, addStockArrival);
batchesRouter.patch("/:id", verifyToken, verifyOperator, updateBatch);
batchesRouter.delete("/:id", verifyToken, verifyOperator, removeBatch);
batchesRouter.get("/:id/orders", verifyToken, verifyOperator, getBatchOrders);

// Admin oversight (registered before the public /:id detail)
batchesRouter.get("/admin/list", verifyToken, verifyAdmin, listAdmin);
batchesRouter.get("/admin/:id", verifyToken, verifyAdmin, getAdminBatch);
batchesRouter.patch("/admin/:id/status", verifyToken, verifyAdmin, updateAdminBatchStatus);

// Public detail (registered last so /mine and /stats win)
batchesRouter.get("/:id", getPublicBatch);
