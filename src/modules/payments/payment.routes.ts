import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyUser } from "../../common/middleware/roles.js";
import {
  gatewayCallback,
  getMyPayment,
  initiatePayment,
  listMyPayments,
} from "./payment.controller.js";

export const paymentsRouter = Router();

// Payment initiation (authenticated buyer) and gateway callbacks (public,
// server-to-server validated — a callback alone is never proof of payment)
paymentsRouter.post("/initiate", verifyToken, verifyUser, initiatePayment);
paymentsRouter.post("/callback/success", gatewayCallback("success"));
paymentsRouter.post("/callback/fail", gatewayCallback("fail"));
paymentsRouter.post("/callback/cancel", gatewayCallback("cancel"));
paymentsRouter.post("/callback/ipn", gatewayCallback("ipn"));

// PDF API table: the buyer's own payments.
paymentsRouter.get("/my", verifyToken, verifyUser, listMyPayments);
paymentsRouter.get("/:id", verifyToken, verifyUser, getMyPayment);
