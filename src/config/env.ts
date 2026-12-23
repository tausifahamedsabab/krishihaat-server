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

function parseOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized === "0.0.0.0"
  );
}

function parseHttpUrl(
  name: string,
  value: string | undefined,
  options: { required: boolean; allowLocalhost: boolean; defaultValue?: string },
): string | undefined {
  const trimmed = value?.trim() ?? "";

  if (trimmed === "") {
    if (options.defaultValue !== undefined) return options.defaultValue;
    if (options.required) {
      throw new Error(`${name} is required in production.`);
    }
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${name}. Expected a valid http(s) URL.`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Invalid ${name}. Expected a valid http(s) URL.`);
  }

  if (!options.allowLocalhost && isLocalHostname(url.hostname)) {
    throw new Error(`${name} must not point to localhost in production.`);
  }

  return trimmed.replace(/\/+$/, "");
}

function parseClientUrl(value: string | undefined, nodeEnv: NodeEnvironment): string {
  const isProduction = nodeEnv === "production";
  const parsed = parseHttpUrl("CLIENT_URL", value, {
    required: isProduction,
    allowLocalhost: !isProduction,
    defaultValue: isProduction ? undefined : "http://localhost:3000",
  });
  return parsed as string;
}

function parseBaseUrl(
  name: string,
  value: string | undefined,
  options: { requiredInProduction: boolean; nodeEnv: NodeEnvironment },
): string | undefined {
  const isProduction = options.nodeEnv === "production";
  return parseHttpUrl(name, value, {
    required: isProduction && options.requiredInProduction,
    allowLocalhost: !isProduction,
  });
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

export interface EnvSource {
  NODE_ENV?: string;
  PORT?: string;
  CLIENT_URL?: string;
  MONGODB_URI?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  AUTH_COOKIE_SAME_SITE?: string;
  CRON_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  IMGBB_API_KEY?: string;
  SSLCOMMERZ_STORE_ID?: string;
  SSLCOMMERZ_STORE_PASSWORD?: string;
  SSLCOMMERZ_IS_LIVE?: string;
  SERVER_URL?: string;
  /** @deprecated Old name of SERVER_URL; still read as a fallback. */
  SERVER_PUBLIC_URL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  MAINTENANCE_MODE?: string;
  ENABLE_STOCK_OUT_PREORDER?: string;
}

const COOKIE_SAME_SITE_VALUES = ["lax", "none", "strict"] as const;

type CookieSameSite = (typeof COOKIE_SAME_SITE_VALUES)[number];

function parseCookieSameSite(value: string | undefined): CookieSameSite {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return "lax";
  }
  if (!(COOKIE_SAME_SITE_VALUES as readonly string[]).includes(normalized)) {
    throw new Error(
      `Invalid AUTH_COOKIE_SAME_SITE "${value}". Expected one of: ${COOKIE_SAME_SITE_VALUES.join(", ")}.`,
    );
  }
  return normalized as CookieSameSite;
}

export function buildEnv(source: EnvSource) {
  const nodeEnv = parseNodeEnvironment(source.NODE_ENV);
  const isProductionEnv = nodeEnv === "production";

  const mongodbUri = parseOptionalString(source.MONGODB_URI);
  const betterAuthSecret = parseOptionalString(source.BETTER_AUTH_SECRET);

  if (isProductionEnv && !mongodbUri) {
    throw new Error("MONGODB_URI is required in production.");
  }
  if (isProductionEnv && !betterAuthSecret) {
    throw new Error("BETTER_AUTH_SECRET is required in production.");
  }

  const betterAuthUrl = parseBaseUrl("BETTER_AUTH_URL", source.BETTER_AUTH_URL, {
    requiredInProduction: true,
    nodeEnv,
  });
  const authCookieSameSite = parseCookieSameSite(source.AUTH_COOKIE_SAME_SITE);
  if (authCookieSameSite === "none" && betterAuthUrl && !betterAuthUrl.startsWith("https://")) {
    throw new Error("AUTH_COOKIE_SAME_SITE=none requires an https BETTER_AUTH_URL.");
  }

  return {
    nodeEnv,
    port: parsePort(source.PORT),
    clientUrl: parseClientUrl(source.CLIENT_URL, nodeEnv),
    // Required to start the server. Enforced here in production and by
    // connectDatabase()/initializeAuth() as a safety net. Never log this value.
    mongodbUri,
    // Better Auth (required before listening; enforced here in production and by
    // initializeAuth() as a safety net). Never log these values.
    betterAuthSecret,
    betterAuthUrl,
    // Cross-site deployments (separate frontend/API domains) need
    // SameSite=None; same-site deployments keep the safer default "lax".
    authCookieSameSite,
    // Shared secret for the Vercel Cron expiry endpoint. Optional: without it
    // the cron endpoint refuses to run (503) and never processes anything.
    cronSecret: parseOptionalString(source.CRON_SECRET),
    // Google OAuth (optional: provider is only enabled when both are set).
    googleClientId: parseOptionalString(source.GOOGLE_CLIENT_ID),
    googleClientSecret: parseOptionalString(source.GOOGLE_CLIENT_SECRET),
    // Image hosting (ImgBB) - server only. Uploads return 503 until set.
    imgbbApiKey: parseOptionalString(source.IMGBB_API_KEY),
    // SSLCommerz - server only; sandbox unless IS_LIVE is exactly "true".
    sslCommerzStoreId: parseOptionalString(source.SSLCOMMERZ_STORE_ID),
    sslCommerzStorePassword: parseOptionalString(source.SSLCOMMERZ_STORE_PASSWORD),
    sslCommerzIsLive: source.SSLCOMMERZ_IS_LIVE === "true",
    // Public base URL of this API (SSLCommerz callbacks). SERVER_URL is the
    // current name; the old SERVER_PUBLIC_URL is still read as a fallback.
    serverUrl: parseBaseUrl(
      "SERVER_URL",
      parseOptionalString(source.SERVER_URL) ?? parseOptionalString(source.SERVER_PUBLIC_URL),
      {
        requiredInProduction: true,
        nodeEnv,
      },
    ),
    // Gemini - server only.
    geminiApiKey: parseOptionalString(source.GEMINI_API_KEY),
    geminiModel: parseOptionalString(source.GEMINI_MODEL) ?? "gemini-3.5-flash-lite",
    // Maintenance mode: when true, public API routes return 503 MAINTENANCE_MODE.
    // /api/health remains accessible; verified DB-backed admins may bypass.
    maintenanceMode: parseBooleanEnv(source.MAINTENANCE_MODE, false),
    // Extra feature (not an assignment requirement): allow stock-out
    // preorders that join the FIFO queue. Off by default so the PDF's
    // "Sold Out" behavior applies unless explicitly enabled.
    enableStockOutPreorder: parseBooleanEnv(source.ENABLE_STOCK_OUT_PREORDER, false),
  } as const;
}

export const env = buildEnv(process.env as EnvSource);

export const isProduction = env.nodeEnv === "production";
