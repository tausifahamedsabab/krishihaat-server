import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyAdmin } from "../../common/middleware/roles.js";
import { listAdmin as listAdminBatches } from "../batches/batch.controller.js";
import { listAdmin as listAdminPayments } from "../payments/payment.controller.js";
import { listAdminUsersHandler, patchAdminVerifyOperator } from "../users/user.controller.js";
import { getStats } from "./admin.controller.js";

export const adminRouter = Router();

adminRouter.get("/stats", verifyToken, verifyAdmin, getStats);

// PDF API table: admin oversight of users, batches and payments.
adminRouter.get("/users", verifyToken, verifyAdmin, listAdminUsersHandler);
adminRouter.patch("/users/:id/verify", verifyToken, verifyAdmin, patchAdminVerifyOperator);
adminRouter.get("/batches", verifyToken, verifyAdmin, listAdminBatches);
adminRouter.get("/payments", verifyToken, verifyAdmin, listAdminPayments);
