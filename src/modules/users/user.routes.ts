import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import {
  getAdminUser,
  getMe,
  getMyStats,
  patchAdminRole,
  patchMe,
} from "./user.controller.js";

export const usersRouter = Router();

usersRouter.get("/me", verifyToken, getMe);
usersRouter.get("/me/stats", verifyToken, getMyStats);
usersRouter.patch("/me", verifyToken, patchMe);
// Admin user management lives under /api/admin (see admin.routes.ts);
// the role bootstrap route stays here.
usersRouter.get("/admin/:id", verifyToken, verifyAdmin, getAdminUser);
usersRouter.patch("/admin/:id/role", verifyToken, verifyAdmin, patchAdminRole);
