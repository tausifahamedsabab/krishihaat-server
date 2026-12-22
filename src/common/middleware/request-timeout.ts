import type { NextFunction, Request, Response } from "express";

interface RequestTimeoutOptions {
  timeoutMs: number;
  exempt?: (req: Request) => boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function defaultExempt(req: Request): boolean {
  const path = (req.originalUrl || req.path).split("?")[0] || "";
  return (
    path === "/api/health" ||
    path.startsWith("/api/health/") ||
    path.startsWith("/api/payments/callback/") ||
    path.startsWith("/api/uploads") ||
    path.startsWith("/api/ai")
  );
}

export function createRequestTimeout(options: Partial<RequestTimeoutOptions> = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const exempt = options.exempt ?? defaultExempt;

  return function requestTimeout(req: Request, res: Response, next: NextFunction): void {
    if (exempt(req)) {
      next();
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (settled || res.headersSent) return;
      settled = true;
      res.status(504).json({
        success: false,
        message: "The request took too long to complete. Please try again.",
        code: "REQUEST_TIMEOUT",
      });
    }, timeoutMs);

    const clear = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
    };

    res.on("finish", clear);
    res.on("close", clear);
    next();
  };
}
