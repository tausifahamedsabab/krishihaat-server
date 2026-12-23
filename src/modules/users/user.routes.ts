import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import {
  getMe,
  getMyStats,
  patchAdminRole,
  patchMe,
} from "./user.controller.js";

export const usersRouter = Router();

usersRouter.get("/me", verifyToken, getMe);
usersRouter.get("/me/stats", verifyToken, getMyStats);
usersRouter.patch("/me", verifyToken, patchMe);
// Admin role bootstrap route (management lists live under /api/admin).
usersRouter.patch("/admin/:id/role", verifyToken, verifyAdmin, patchAdminRole);
