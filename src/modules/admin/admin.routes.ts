import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import { getStats } from "./admin.controller.js";

export const adminRouter = Router();

adminRouter.get("/stats", verifyToken, verifyAdmin, getStats);
