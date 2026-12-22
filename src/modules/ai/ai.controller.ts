import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../../common/http-error.js";
import { askAssistant, parseAiChatInput } from "./ai.service.js";

export async function chat(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!req.user) throw new HttpError(401, "Unauthorized");

    const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;
    const input = parseAiChatInput(body);
    const result = await askAssistant(req.user.id, input);

    res.status(200).json({
      success: true,
      data: { reply: result.reply, role: "assistant" },
    });
  } catch (error) {
    next(error);
  }
}
