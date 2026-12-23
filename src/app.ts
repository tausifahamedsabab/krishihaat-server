import cors from "cors";
import express from "express";

import { errorHandler, notFoundHandler } from "./common/middleware/error-handler.js";
import { maintenanceMode } from "./common/middleware/maintenance.js";
import { env } from "./config/env.js";
import { authHandler } from "./modules/auth/auth.routes.js";
import { adminRouter } from "./modules/admin/admin.routes.js";
import { aiRouter } from "./modules/ai/ai.routes.js";
import { batchesRouter, operatorRouter } from "./modules/batches/batch.routes.js";
import { cropsRouter } from "./modules/crops/crop.routes.js";
import { healthRouter } from "./modules/health/health.routes.js";
import { notificationsRouter } from "./modules/notifications/notification.routes.js";
import { ordersRouter } from "./modules/orders/order.routes.js";
import { createPreorderExpiryCronHandler } from "./modules/orders/preorder-expiry.cron.js";
import { paymentsRouter } from "./modules/payments/payment.routes.js";
import { uploadsRouter } from "./modules/uploads/upload.routes.js";
import { usersRouter } from "./modules/users/user.routes.js";

export const app = express();

app.use(
  cors({
    origin: env.clientUrl,
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Maintenance guard: returns 503 MAINTENANCE_MODE for non-health, non-auth API
// requests unless the caller is a DB-verified admin. Mounted before route handlers.
app.use("/api", maintenanceMode);

// Better Auth reads the raw request body itself, so its handler must be
// mounted before express.json() (official Express integration).
app.all("/api/auth/*", authHandler);

// Body limits keep oversized payloads bounded; oversized/invalid JSON is mapped by
// the global error handler (413/400) without leaking internals.
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));

app.use("/api/health", healthRouter);
// Vercel Cron: protected by CRON_SECRET (Bearer), never public.
app.get("/api/cron/preorder-expiry", createPreorderExpiryCronHandler());
app.use("/api/users", usersRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/crops", cropsRouter);
app.use("/api/batches", batchesRouter);
app.use("/api/operator", operatorRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/ai", aiRouter);
app.use("/api/notifications", notificationsRouter);

app.use(notFoundHandler);
app.use(errorHandler);
