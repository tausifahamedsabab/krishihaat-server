import cors from "cors";
import express from "express";

import { errorHandler, notFoundHandler } from "./common/middleware/error-handler.js";
import { env } from "./config/env.js";
import { healthRouter } from "./modules/health/health.routes.js";

export const app = express();

app.use(
  cors({
    origin: env.clientUrl,
  }),
);
app.use(express.json());

app.use("/api/health", healthRouter);

app.use(notFoundHandler);
app.use(errorHandler);
