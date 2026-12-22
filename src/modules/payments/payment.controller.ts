import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { parsePagination } from "../orders/order.service.js";
import {
  getAdminPaymentById,
  getBuyerPaymentById,
  listAdminPayments,
  listBuyerPayments,
} from "./payment.service.js";

export async function listMyPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const result = await listBuyerPayments(req.user.id, { page, limit, status });

    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function listAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { page, limit } = parsePagination(req.query.page, req.query.limit);
    const result = await listAdminPayments({
      page,
      limit,
      q: typeof req.query.q === "string" ? req.query.q : undefined,
      status: typeof req.query.status === "string" ? req.query.status : undefined,
      dateFrom: typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === "string" ? req.query.dateTo : undefined,
    });
    res.status(200).json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    next(error);
  }
}

export async function getAdminPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const payment = await getAdminPaymentById(req.params.id);
    if (!payment) throw new HttpError(404, "Payment not found.");
    res.status(200).json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
}

export async function getMyPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const payment = await getBuyerPaymentById(req.user.id, req.params.id);
    if (!payment) {
      throw new HttpError(404, "Payment not found.");
    }

    res.status(200).json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
}
