import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { getBuyerOrderStats } from "../orders/order.service.js";
import {
  parseUserRole,
  setOperatorVerification,
  setUserRole,
  updateOwnProfile,
} from "./user.service.js";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export async function getMe(req: Request, res: Response): Promise<void> {
  res.status(200).json({ success: true, data: req.user });
}

export async function getMyStats(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");
    const stats = await getBuyerOrderStats(req.user.id);
    res.status(200).json({ success: true, data: stats });
  } catch (error) {
    next(error);
  }
}

export async function patchMe(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");
    const updated = await updateOwnProfile(req.user.id, asRecord(req.body));
    res.status(200).json({ success: true, message: "Profile updated", data: updated });
  } catch (error) {
    next(error);
  }
}

export async function patchAdminRole(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const role = parseUserRole(asRecord(req.body).role);
    const updated = await setUserRole(req.params.id, role);
    res.status(200).json({ success: true, message: "User role updated", data: updated });
  } catch (error) {
    next(error);
  }
}

export async function patchAdminVerifyOperator(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { verified } = asRecord(req.body);
    if (typeof verified !== "boolean") {
      throw new HttpError(400, "Field \"verified\" must be a boolean.");
    }
    const updated = await setOperatorVerification(req.params.id, verified);
    res.status(200).json({
      success: true,
      message: verified ? "Operator verified" : "Operator verification removed",
      data: updated,
    });
  } catch (error) {
    next(error);
  }
}
