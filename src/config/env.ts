// Load a local git-ignored `.env` file when one exists (Node's built-in
// loader; no extra dependency). Real environment variables take precedence
// because loadEnvFile does not overwrite values that are already set.
try {
  process.loadEnvFile();
} catch {
  // No local .env file is fine: fall back to the process environment.
}

const NODE_ENVIRONMENTS = ["development", "test", "production"] as const;

type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];

function parseNodeEnvironment(value: string | undefined): NodeEnvironment {
  if (value === undefined || value === "") {
    return "development";
  }

  if ((NODE_ENVIRONMENTS as readonly string[]).includes(value)) {
    return value as NodeEnvironment;
  }

  throw new Error(
    `Invalid NODE_ENV "${value}". Expected one of: ${NODE_ENVIRONMENTS.join(", ")}.`,
  );
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === "") {
    return 5000;
  }

  const port = Number(value);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT "${value}". Expected an integer between 1 and 65535.`);
  }

  return port;
}

function parseClientUrl(value: string | undefined): string {
  const clientUrl = value?.trim() ?? "";

  if (clientUrl === "") {
    return "http://localhost:3000";
  }

  let url: URL;
  try {
    url = new URL(clientUrl);
  } catch {
    throw new Error("Invalid CLIENT_URL. Expected a valid http(s) URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Invalid CLIENT_URL. Expected a valid http(s) URL.");
  }

  return clientUrl;
}

function parseOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseBaseUrl(value: string | undefined): string | undefined {
  const parsed = parseOptionalString(value);
  return parsed ? parsed.replace(/\/+$/, "") : undefined;
}

function parseBooleanEnv(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === "") {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Invalid boolean environment value "${value}". Expected true/false/1/0.`);
}

export const env = {
  nodeEnv: parseNodeEnvironment(process.env.NODE_ENV),
  port: parsePort(process.env.PORT),
  clientUrl: parseClientUrl(process.env.CLIENT_URL),
  // Required to start the server. Enforced by connectDatabase() in
  // src/config/db.ts so startup fails clearly instead of silently
  // pretending the database is connected. Never log this value.
  mongodbUri: parseOptionalString(process.env.MONGODB_URI),
  // Better Auth (required before listening; enforced by initializeAuth()).
  // Never log these values.
  betterAuthSecret: parseOptionalString(process.env.BETTER_AUTH_SECRET),
  betterAuthUrl: parseBaseUrl(process.env.BETTER_AUTH_URL),
  // Google OAuth (optional: provider is only enabled when both are set).
  googleClientId: parseOptionalString(process.env.GOOGLE_CLIENT_ID),
  googleClientSecret: parseOptionalString(process.env.GOOGLE_CLIENT_SECRET),
  // Image hosting (ImgBB) — server only. Uploads return 503 until set.
  imgbbApiKey: parseOptionalString(process.env.IMGBB_API_KEY),
  // SSLCommerz — server only; sandbox unless IS_LIVE is exactly "true".
  sslCommerzStoreId: parseOptionalString(process.env.SSLCOMMERZ_STORE_ID),
  sslCommerzStorePassword: parseOptionalString(process.env.SSLCOMMERZ_STORE_PASSWORD),
  sslCommerzIsLive: process.env.SSLCOMMERZ_IS_LIVE === "true",
  serverPublicUrl: parseBaseUrl(process.env.SERVER_PUBLIC_URL),
  // Gemini — server only.
  geminiApiKey: parseOptionalString(process.env.GEMINI_API_KEY),
  geminiModel: parseOptionalString(process.env.GEMINI_MODEL) ?? "gemini-3.5-flash-lite",
  // Maintenance mode: when true, public API routes return 503 MAINTENANCE_MODE.
  // /api/health remains accessible; verified DB-backed admins may bypass.
  maintenanceMode: parseBooleanEnv(process.env.MAINTENANCE_MODE, false),
} as const;

export const isProduction = env.nodeEnv === "production";
