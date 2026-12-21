import { Router } from "express";

import { isDatabaseConnected } from "../../config/db";
import { getHealth, getReadiness } from "./health.controller";

export function createHealthRouter(
  databaseConnected: () => boolean = isDatabaseConnected,
): Router {
  const router = Router();

  router.get("/", getHealth);
  router.get("/ready", getReadiness(databaseConnected));

  return router;
}

export const healthRouter = createHealthRouter();
