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

export const env = {
  nodeEnv: parseNodeEnvironment(process.env.NODE_ENV),
  port: parsePort(process.env.PORT),
  corsOrigin: parseOptionalString(process.env.CORS_ORIGIN) ?? "http://localhost:3000",
  // Optional for now: Phase 1 endpoints (e.g. /api/health) must run without
  // database credentials. Later phases will require this value.
  mongodbUri: parseOptionalString(process.env.MONGODB_URI),
} as const;

export const isProduction = env.nodeEnv === "production";
