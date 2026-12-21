import cors from "cors";
import express from "express";

import { errorHandler, notFoundHandler } from "./common/middleware/error-handler";
import { env } from "./config/env";
import { healthRouter } from "./modules/health/health.routes";

export const app = express();

app.use(
  cors({
    origin: env.corsOrigin,
  }),
);
app.use(express.json());

app.use("/api/health", healthRouter);

app.use(notFoundHandler);
app.use(errorHandler);
