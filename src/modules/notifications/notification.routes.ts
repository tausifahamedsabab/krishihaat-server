import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyUser } from "../../common/middleware/roles.js";
import { getMyNotificationFeed, markNotificationsRead } from "./notification.controller.js";

export const notificationsRouter = Router();

notificationsRouter.get("/my", verifyToken, verifyUser, getMyNotificationFeed);
notificationsRouter.post("/read", verifyToken, verifyUser, markNotificationsRead);
