import type { RequestHandler } from "express";
import { toNodeHandler } from "better-auth/node";

import { getAuth } from "../../config/auth.js";

/**
 * Better Auth's Express handler. Mounted before express.json() in app.ts
 * because the handler reads the raw request body itself.
 */
export const authHandler: RequestHandler = (req, res, next) => {
  try {
    const handler = toNodeHandler(getAuth()) as unknown as RequestHandler;
    handler(req, res, next);
  } catch (error) {
    next(error);
  }
};
