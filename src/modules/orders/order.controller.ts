import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import {
  createBuyerOrderAndStartPayment,
  getBuyerOrderById,
  listBuyerOrders,
  parseBuyerOrderInput,
  parsePagination,
} from "./order.service.js";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export async function createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const input = parseBuyerOrderInput(asRecord(req.body));
    const { order, payment } = await createBuyerOrderAndStartPayment(req.user.id, input);

    res.status(201).json({
      success: true,
      message: payment
        ? "Order created. Redirecting to the SSLCommerz checkout."
        : "Preorder queued. Payment opens once stock is allocated.",
      data: order,
      payment,
    });
  } catch (error) {
    next(error);
  }
}

export async function listMyOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const result = await listBuyerOrders(req.user.id, { page, limit, status });

    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function getMyOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const order = await getBuyerOrderById(req.user.id, req.params.id);
    if (!order) {
      throw new HttpError(404, "Order not found.");
    }

    res.status(200).json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
}
