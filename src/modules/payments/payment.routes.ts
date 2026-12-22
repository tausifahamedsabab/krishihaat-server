import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyUser } from "../../common/middleware/roles.js";
import { getMyPayment, listMyPayments } from "./payment.controller.js";

export const paymentsRouter = Router();

paymentsRouter.get("/", verifyToken, verifyUser, listMyPayments);
paymentsRouter.get("/:id", verifyToken, verifyUser, getMyPayment);
