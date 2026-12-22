import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import { create, getPublicCrop, listAdmin, listPublic, remove, update, updateStatus } from "./crop.controller.js";

export const cropsRouter = Router();

// Public (active crops only)
cropsRouter.get("/", listPublic);

// Admin management (registered before /:id)
cropsRouter.get("/manage", verifyToken, verifyAdmin, listAdmin);
cropsRouter.post("/", verifyToken, verifyAdmin, create);
cropsRouter.patch("/:id/status", verifyToken, verifyAdmin, updateStatus);
cropsRouter.patch("/:id", verifyToken, verifyAdmin, update);
cropsRouter.delete("/:id", verifyToken, verifyAdmin, remove);

cropsRouter.get("/:id", getPublicCrop);
