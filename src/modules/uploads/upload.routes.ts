import { Router } from "express";

import { verifyToken } from "../../common/middleware/auth.js";
import { verifyOperatorOrAdmin } from "../../common/middleware/roles.js";
import { uploadImage } from "./upload.controller.js";

export const uploadsRouter = Router();

uploadsRouter.post("/image", verifyToken, verifyOperatorOrAdmin, uploadImage);
