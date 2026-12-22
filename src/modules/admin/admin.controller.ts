import type { NextFunction, Request, Response } from "express";

import { getAdminStats } from "./admin.service.js";

export async function getStats(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const stats = await getAdminStats();
    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    next(error);
  }
}
