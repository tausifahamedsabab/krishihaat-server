import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import {
  getMyNotifications,
  markAllNotificationsRead,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "./notification.service.js";

function parseLimit(value: unknown): number {
  if (value === undefined) return 20;
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new HttpError(400, "Limit must be an integer between 1 and 50.");
  }
  const limit = Number.parseInt(value, 10);
  if (limit < 1 || limit > 50) {
    throw new HttpError(400, "Limit must be an integer between 1 and 50.");
  }
  return limit;
}

function parseCategory(value: unknown): NotificationCategory | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(NOTIFICATION_CATEGORIES as readonly string[]).includes(value)) {
    throw new HttpError(400, `Category must be one of: ${NOTIFICATION_CATEGORIES.join(", ")}.`);
  }
  return value as NotificationCategory;
}

function parseUnreadOnly(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new HttpError(400, "Unread filter must be true or false.");
}

export async function getMyNotificationFeed(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const category = parseCategory(req.query.category);
    const unreadOnly = parseUnreadOnly(req.query.unread);
    const limit = parseLimit(req.query.limit);

    const result = await getMyNotifications(req.user, { category, unreadOnly, limit });

    res.status(200).json({
      success: true,
      data: {
        notifications: result.notifications,
        summary: result.summary,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function markNotificationsRead(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    // Identity comes only from the verified token; any userId in the
    // request body is deliberately ignored.
    const result = await markAllNotificationsRead(req.user.id);

    res.status(200).json({
      success: true,
      message: "All notifications marked as read",
      data: result,
    });
  } catch (error) {
    next(error);
  }
}
