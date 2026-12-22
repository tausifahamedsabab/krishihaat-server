import { HttpError } from "../../common/http-error.js";
import { env } from "../../config/env.js";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface ParsedImageUpload {
  buffer: Buffer;
  mimeType: string;
}

export function parseImageDataUrl(value: unknown): ParsedImageUpload {
  if (typeof value !== "string") {
    throw new HttpError(400, "An image is required.");
  }

  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(value.trim());
  if (!match) {
    throw new HttpError(400, "Image must be a PNG, JPEG or WebP data URL.");
  }

  const mimeType = match[1] as string;
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new HttpError(400, "Image must be a PNG, JPEG or WebP.");
  }

  const buffer = Buffer.from(match[2] as string, "base64");
  if (buffer.length === 0) {
    throw new HttpError(400, "Image data is empty.");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(400, "Image must be 5 MB or smaller.");
  }

  return { buffer, mimeType };
}

export interface UploadImageOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export async function uploadImageToImgBB(
  image: ParsedImageUpload,
  options: UploadImageOptions = {},
): Promise<{ url: string }> {
  const apiKey = options.apiKey ?? env.imgbbApiKey;
  if (!apiKey) {
    throw new HttpError(503, "Image hosting is not configured.");
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const formData = new FormData();
  formData.append("image", image.buffer.toString("base64"));
  formData.append("name", "krishihaat-image");

  let response: Response;
  try {
    response = await fetchImpl(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      body: formData,
    });
  } catch {
    throw new HttpError(502, "Image hosting is unavailable right now.");
  }

  if (!response.ok) {
    throw new HttpError(502, "Image hosting rejected the upload.");
  }

  const payload = (await response.json().catch(() => null)) as
    | { data?: { url?: string } }
    | null;
  const url = payload?.data?.url;
  if (!url) {
    throw new HttpError(502, "Image hosting returned an invalid response.");
  }

  return { url };
}
