import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { parsePagination } from "../orders/order.service.js";
import { env } from "../../config/env.js";
import {
  getAdminPaymentById,
  getBuyerPaymentById,
  initiatePaymentForOrder,
  listAdminPayments,
  listBuyerPayments,
  processGatewayCallback,
  type GatewayCallbackKind,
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

export async function initiatePayment(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;
    const orderId = body.orderId;
    if (typeof orderId !== "string" || orderId.trim() === "") {
      throw new HttpError(400, "Field \"orderId\" is required.");
    }

    const result = await initiatePaymentForOrder(req.user.id, orderId);
    res.status(201).json({ success: true, message: "Payment initiated", data: result });
  } catch (error) {
    next(error);
  }
}

export function gatewayCallback(kind: GatewayCallbackKind) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;

    try {
      const result = await processGatewayCallback(kind, body);

      if (kind === "ipn") {
        res.status(200).send("OK");
        return;
      }

      const params = new URLSearchParams();
      if (result.orderId) params.set("orderId", result.orderId);
      if (result.tranId) params.set("tranId", result.tranId);
      if (result.batchId) params.set("batchId", result.batchId);
      if (result.outcome === "refund_pending") params.set("status", "refund_pending");
      if (result.outcome === "invalid") params.set("status", "invalid");

      // PDF pages: /payment/success, /payment/fail and /payment/cancel.
      const page =
        result.outcome === "success" || result.outcome === "refund_pending"
          ? "success"
          : result.outcome === "cancelled"
            ? "cancel"
            : "fail";
      const query = params.toString();
      res.redirect(`${env.clientUrl}/payment/${page}${query ? `?${query}` : ""}`);
    } catch (error) {
      if (kind === "ipn") {
        next(error);
        return;
      }
      res.redirect(`${env.clientUrl}/payment/fail?status=failed`);
    }
  };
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
