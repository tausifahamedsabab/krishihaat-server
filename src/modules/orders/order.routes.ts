import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyUser } from "../../common/middleware/roles.js";
import { createOrder, getMyOrder, listMyOrders } from "./order.controller.js";

export const ordersRouter = Router();

ordersRouter.post("/", verifyToken, verifyUser, createOrder);
ordersRouter.get("/", verifyToken, verifyUser, listMyOrders);
ordersRouter.get("/:id", verifyToken, verifyUser, getMyOrder);
