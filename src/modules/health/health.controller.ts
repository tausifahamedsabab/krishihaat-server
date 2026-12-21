import type { Request, Response } from "express";

export function getHealth(_req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    message: "KrishiHaat API is running",
    timestamp: new Date().toISOString(),
  });
}

export function getReadiness(isDatabaseConnected: () => boolean) {
  return (_req: Request, res: Response): void => {
    const ready = isDatabaseConnected();

    res.status(ready ? 200 : 503).json({
      success: ready,
      message: ready ? "Database connection is ready" : "Database is not ready",
      timestamp: new Date().toISOString(),
    });
  };
}
