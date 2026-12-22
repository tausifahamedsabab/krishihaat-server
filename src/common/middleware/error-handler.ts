import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../http-error.js";

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, message: err.message });
    return;
  }

  // Log only the error name: messages from drivers/libraries can embed
  // connection details and must never reach logs or responses.
  console.error(`Unhandled error: ${err.name}`);
  res.status(500).json({
    success: false,
    message: "Internal server error",
  });
}
