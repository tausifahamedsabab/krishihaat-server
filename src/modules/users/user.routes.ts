import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import {
  getMe,
  getMyStats,
  patchAdminRole,
  patchAdminVerifyOperator,
  patchMe,
} from "./user.controller.js";

export const usersRouter = Router();

usersRouter.get("/me", verifyToken, getMe);
usersRouter.get("/me/stats", verifyToken, getMyStats);
usersRouter.patch("/me", verifyToken, patchMe);
usersRouter.patch("/admin/:id/role", verifyToken, verifyAdmin, patchAdminRole);
usersRouter.patch(
  "/admin/:id/verify-operator",
  verifyToken,
  verifyAdmin,
  patchAdminVerifyOperator,
);
