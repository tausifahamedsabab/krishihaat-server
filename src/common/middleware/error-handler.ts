import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";

import { HttpError } from "../http-error.js";
import { env } from "../../config/env.js";

interface ErrorBody {
  success: false;
  message: string;
  code?: string;
  retryAfterSeconds?: number;
}

function sendError(
  res: Response,
  status: number,
  message: string,
  options: { code?: string; retryAfterSeconds?: number } = {},
): void {
  if (res.headersSent) {
    return;
  }

  if (typeof options.retryAfterSeconds === "number" && options.retryAfterSeconds > 0) {
    res.setHeader("Retry-After", String(Math.ceil(options.retryAfterSeconds)));
  }

  const body: ErrorBody = { success: false, message };
  if (options.code) body.code = options.code;
  if (typeof options.retryAfterSeconds === "number" && options.retryAfterSeconds > 0) {
    body.retryAfterSeconds = Math.ceil(options.retryAfterSeconds);
  }

  res.status(status).json(body);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getStatus(value: unknown): number | undefined {
  if (!isObject(value)) return undefined;
  const status = value.status;
  if (typeof status === "number" && Number.isInteger(status)) return status;
  const statusCode = value.statusCode;
  if (typeof statusCode === "number" && Number.isInteger(statusCode)) return statusCode;
  return undefined;
}

function isBodyParserSyntaxError(error: unknown): boolean {
  return (
    error instanceof SyntaxError &&
    getStatus(error) === 400 &&
    isObject(error) &&
    "body" in error
  );
}

function isPayloadTooLarge(error: unknown): boolean {
  if (!isObject(error)) return false;
  return (
    getStatus(error) === 413 ||
    error.type === "entity.too.large" ||
    error.name === "PayloadTooLargeError"
  );
}

function isMongooseValidationError(error: unknown): error is mongoose.Error.ValidationError {
  return error instanceof mongoose.Error.ValidationError;
}

function isMongooseCastError(error: unknown): error is mongoose.Error.CastError {
  return error instanceof mongoose.Error.CastError;
}

function isDuplicateKeyError(error: unknown): error is { code: number; keyValue?: Record<string, unknown> } {
  return isObject(error) && error.code === 11000;
}

function isJwtError(error: unknown): boolean {
  if (!isObject(error) || typeof error.name !== "string") return false;
  return ["JsonWebTokenError", "TokenExpiredError", "NotBeforeError", "JWTExpired", "JWTInvalid"].includes(
    error.name,
  );
}

function isDatabaseUnavailableError(error: unknown): boolean {
  if (!isObject(error)) return false;
  const name = typeof error.name === "string" ? error.name : "";
  if (
    [
      "MongooseServerSelectionError",
      "MongoServerSelectionError",
      "MongoNetworkError",
      "MongoNetworkTimeoutError",
      "MongoTopologyClosedError",
    ].includes(name)
  ) {
    return true;
  }
  // Mongoose buffering timeout / disconnected state errors.
  const message = typeof error.message === "string" ? error.message : "";
  if (name === "MongooseError" && /buffering timed out|before initial connection/i.test(message)) {
    return true;
  }
  return false;
}

function safeErrorName(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  if (isObject(error) && typeof error.name === "string") return error.name;
  return "UnknownError";
}

export function notFoundHandler(_req: Request, res: Response): void {
  sendError(res, 404, "The requested resource was not found.", { code: "NOT_FOUND" });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  if (err instanceof HttpError) {
    sendError(res, err.status, err.message, {
      code: err.code,
      retryAfterSeconds: err.retryAfterSeconds,
    });
    return;
  }

  if (isBodyParserSyntaxError(err)) {
    sendError(res, 400, "Invalid JSON request body.", { code: "INVALID_JSON" });
    return;
  }

  if (isPayloadTooLarge(err)) {
    sendError(res, 413, "Request body is too large.", { code: "PAYLOAD_TOO_LARGE" });
    return;
  }

  if (isMongooseValidationError(err)) {
    const details = Object.values(err.errors)
      .map((item) => item.message)
      .filter(Boolean)
      .slice(0, 3);
    const message = details.length > 0 ? details.join(" ") : "Request validation failed.";
    sendError(res, 400, message, { code: "VALIDATION_ERROR" });
    return;
  }

  if (isMongooseCastError(err)) {
    sendError(res, 400, "The requested resource identifier is invalid.", { code: "INVALID_ID" });
    return;
  }

  if (isDuplicateKeyError(err)) {
    sendError(res, 409, "A record with this value already exists.", { code: "DUPLICATE_KEY" });
    return;
  }

  if (isJwtError(err)) {
    sendError(res, 401, "Unauthorized", { code: "UNAUTHORIZED" });
    return;
  }

  if (isDatabaseUnavailableError(err)) {
    console.error(`Database unavailable while handling ${req.method} ${req.originalUrl}: ${safeErrorName(err)}`);
    sendError(res, 503, "Service temporarily unavailable. Please try again later.", {
      code: "SERVICE_UNAVAILABLE",
    });
    return;
  }

  const name = safeErrorName(err);
  // Log only non-sensitive diagnostics. Never log request bodies, auth headers, or secrets.
  console.error(`Unhandled error: ${name} (${req.method} ${req.path})`);
  if (env.nodeEnv !== "production" && err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  sendError(res, 500, "Internal server error", { code: "INTERNAL_ERROR" });
}
