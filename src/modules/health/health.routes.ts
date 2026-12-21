import { Router } from "express";

import { isDatabaseConnected } from "../../config/db.js";
import { getHealth, getReadiness } from "./health.controller.js";

export function createHealthRouter(
  databaseConnected: () => boolean = isDatabaseConnected,
): Router {
  const router = Router();

  router.get("/", getHealth);
  router.get("/ready", getReadiness(databaseConnected));

  return router;
}

export const healthRouter = createHealthRouter();
