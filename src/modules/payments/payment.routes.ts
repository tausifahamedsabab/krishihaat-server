import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin, verifyUser } from "../../common/middleware/roles.js";
import {
  getAdminPayment,
  getMyPayment,
  listAdmin,
  listMyPayments,
} from "./payment.controller.js";

export const paymentsRouter = Router();

// Admin oversight (registered before the buyer /:id route)
paymentsRouter.get("/admin/list", verifyToken, verifyAdmin, listAdmin);
paymentsRouter.get("/admin/:id", verifyToken, verifyAdmin, getAdminPayment);

paymentsRouter.get("/", verifyToken, verifyUser, listMyPayments);
paymentsRouter.get("/:id", verifyToken, verifyUser, getMyPayment);
