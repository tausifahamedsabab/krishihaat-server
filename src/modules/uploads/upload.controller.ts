import type { NextFunction, Request, Response } from "express";

import { parseImageDataUrl, uploadImageToImgBB } from "./image-hosting.service.js";

export async function uploadImage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;
    const image = parseImageDataUrl(body.imageDataUrl ?? body.image);
    const result = await uploadImageToImgBB(image);

    res.status(201).json({ success: true, message: "Image uploaded", data: result });
  } catch (error) {
    next(error);
  }
}
