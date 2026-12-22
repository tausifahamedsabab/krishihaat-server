import type { NextFunction, Request, Response } from "express";

import { authenticateRequest as defaultAuthenticateRequest } from "./auth.js";
import type { AuthenticatedUser } from "../../modules/users/user.types.js";

function requestPath(req: Request): string {
  // Works whether mounted at /api or at app root.
  return req.originalUrl.split("?")[0] || req.path;
}

function isHealthPath(req: Request): boolean {
  const path = requestPath(req);
  return path === "/api/health" || path.startsWith("/api/health/");
}

function isAuthPath(req: Request): boolean {
  const path = requestPath(req);
  return path === "/api/auth" || path.startsWith("/api/auth/");
}

export function isMaintenanceModeEnabled(envValue = process.env.MAINTENANCE_MODE): boolean {
  if (envValue === undefined || envValue.trim() === "") return false;
  const normalized = envValue.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

export interface MaintenanceModeOptions {
  authenticate?: (req: Request) => Promise<AuthenticatedUser | null>;
  isEnabled?: () => boolean;
}

export function createMaintenanceMode(options: MaintenanceModeOptions = {}) {
  const authenticate = options.authenticate ?? ((req: Request) => defaultAuthenticateRequest(req));
  const isEnabled = options.isEnabled ?? (() => isMaintenanceModeEnabled());

  return async function maintenanceModeMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (!isEnabled()) {
      next();
      return;
    }

    // Monitoring/recovery paths that remain accessible during maintenance.
    if (isHealthPath(req) || isAuthPath(req)) {
      next();
      return;
    }

    // Admin bypass: only a real, DB-verified admin (JWT verified via Better Auth JWKS
    // and user loaded from DB) may bypass maintenance. Client-supplied role claims alone
    // are never trusted.
    try {
      const user = await authenticate(req);
      if (user?.role === "admin") {
        // Attach verified admin so downstream auth middleware can skip rework? No:
        // downstream verifyToken will re-verify safely; we only set user for convenience.
        req.user = user;
        next();
        return;
      }
    } catch {
      // Fall through to maintenance response (no internal details).
    }

    res.status(503).json({
      success: false,
      message: "KrishiHaat is under maintenance. Please try again shortly.",
      code: "MAINTENANCE_MODE",
    });
  };
}

export const maintenanceMode = createMaintenanceMode();
