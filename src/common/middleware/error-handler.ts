import type { NextFunction, Request, Response } from "express";

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

export function errorHandler(
  _err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  console.error(_err);
  res.status(500).json({
    success: false,
    message: "Internal server error",
  });
}
