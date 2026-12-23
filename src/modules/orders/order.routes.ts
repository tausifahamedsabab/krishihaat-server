import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyBuyer, verifyUser } from "../../common/middleware/roles.js";
import { createOrder, getMyOrder, listMyOrders } from "./order.controller.js";

export const ordersRouter = Router();

// Only buyers can place orders (PDF: Pre-Order Flow is Users Only).
ordersRouter.post("/", verifyToken, verifyBuyer, createOrder);
// PDF API table: the buyer's own orders.
ordersRouter.get("/my", verifyToken, verifyUser, listMyOrders);
ordersRouter.get("/:id", verifyToken, verifyUser, getMyOrder);
