import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyUser } from "../../common/middleware/roles.js";
import { chat } from "./ai.controller.js";

export const aiRouter = Router();

aiRouter.post("/chat", verifyToken, verifyUser, chat);
