import type { Db, MongoClient } from "mongodb";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";

import { getAdapterDb, getMongoClient } from "./db.js";
import { env } from "./env.js";
import { USER_ROLES } from "../modules/users/user.types.js";

export const JWT_ISSUER = env.betterAuthUrl;
export const JWT_AUDIENCE = env.betterAuthUrl;
export const JWT_EXPIRE_TIME = "15m";
export const JWT_ALGORITHM = "EdDSA" as const;

/**
 * Server-owned fields (`role`, `isVerified`) use `input: false` so they
 * cannot be set from signup payloads, profile updates, or OAuth profile
 * mapping, and always initialize to the safe defaults.
 */
export const userAdditionalFields = {
  phone: { type: "string", required: false, input: true, returned: true },
  district: { type: "string", required: false, input: true, returned: true },
  address: { type: "string", required: false, input: true, returned: true },
  farmName: { type: "string", required: false, input: true, returned: true },
  // Signup hint only (never stored): the create hook maps it to a role.
  accountType: { type: "string", required: false, input: true, returned: false },
  role: {
    type: [...USER_ROLES] as ["user", "operator", "admin"],
    required: false,
    defaultValue: "user",
    input: false,
    returned: true,
  },
  isVerified: {
    type: "boolean",
    required: false,
    defaultValue: false,
    input: false,
    returned: true,
  },
} as const;

export function validatePasswordComplexity(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 6) {
    return "Password must be at least 6 characters long.";
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password)) {
    return "Password must contain at least one uppercase and one lowercase letter.";
  }
  return null;
}

/**
 * Maps the signup account type to a role. Only the exact value "operator"
 * creates an operator (still unverified); anything else - including a
 * client-supplied "admin" - is a buyer.
 */
export function resolveSignupRole(accountType: unknown): "user" | "operator" {
  return accountType === "operator" ? "operator" : "user";
}

export interface GoogleOAuthStatus {
  /** True only when both credentials are present and non-empty after trimming. */
  enabled: boolean;
  /** Names of the missing variables (never their values). */
  missing: Array<"GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">;
}

/**
 * Single source of truth for whether the Google provider is registered.
 * Both credentials must be non-empty after trimming; whitespace-only values
 * count as missing. The result never contains credential material, so it is
 * safe to log.
 */
export function getGoogleOAuthStatus(
  clientId: string | undefined | null,
  clientSecret: string | undefined | null,
): GoogleOAuthStatus {
  const missing: GoogleOAuthStatus["missing"] = [];
  if (!clientId?.trim()) missing.push("GOOGLE_CLIENT_ID");
  if (!clientSecret?.trim()) missing.push("GOOGLE_CLIENT_SECRET");
  return { enabled: missing.length === 0, missing };
}

/** The Better Auth google provider options, or undefined when disabled. */
export function buildGoogleSocialProvider(
  clientId: string | undefined | null,
  clientSecret: string | undefined | null,
) {
  if (!getGoogleOAuthStatus(clientId, clientSecret).enabled) return undefined;
  return {
    google: {
      clientId: (clientId as string).trim(),
      clientSecret: (clientSecret as string).trim(),
    },
  };
}

export interface CreateAuthOptions {
  secret: string;
  baseURL: string;
  clientUrl: string;
  db: Db;
  client: MongoClient;
  /**
   * Session cookie SameSite policy. "none" (with https) is required when the
   * frontend and API are on different sites; the default "lax" is safer for
   * same-site deployments.
   */
  cookieSameSite?: "lax" | "none" | "strict";
  googleClientId?: string;
  googleClientSecret?: string;
}

export function createAuth(options: CreateAuthOptions) {
  const googleProvider = buildGoogleSocialProvider(options.googleClientId, options.googleClientSecret);

  return betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    trustedOrigins: [options.clientUrl],
    database: mongodbAdapter(options.db, { client: options.client }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      maxPasswordLength: 128,
      requireEmailVerification: false,
    },
    user: {
      modelName: "users",
      additionalFields: userAdditionalFields,
    },
    session: {
      cookieCache: {
        enabled: false,
      },
    },
    advanced: {
      // "lax" by default; "none" lets cross-site frontends send the session
      // cookie (requires https, enforced by env validation).
      defaultCookieAttributes: { sameSite: options.cookieSameSite ?? "lax" },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
    },
    ...(googleProvider ? { socialProviders: googleProvider } : {}),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email") {
          const body = (ctx.body ?? {}) as { password?: unknown };
          const passwordError = validatePasswordComplexity(body.password);
          if (passwordError) {
            throw new APIError("BAD_REQUEST", { message: passwordError });
          }
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const record = user as Record<string, unknown>;
            const { accountType, ...rest } = record;
            // Never trust a client role: it is derived from the account type
            // and always starts unverified (admin can never be self-assigned).
            return { data: { ...rest, role: resolveSignupRole(accountType) } };
          },
        },
      },
    },
    plugins: [
      jwt({
        jwt: {
          issuer: options.baseURL,
          audience: options.baseURL,
          expirationTime: JWT_EXPIRE_TIME,
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
          }),
        },
        jwks: {
          keyPairConfig: { alg: JWT_ALGORITHM },
        },
      }),
    ],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;

let authInstance: AuthInstance | null = null;

export function initializeAuth(): AuthInstance {
  if (authInstance) {
    return authInstance;
  }

  if (!env.betterAuthSecret) {
    throw new Error(
      "BETTER_AUTH_SECRET is not configured. Set BETTER_AUTH_SECRET in the server environment (see .env.example) before starting the server.",
    );
  }

  if (!env.betterAuthUrl) {
    throw new Error(
      "BETTER_AUTH_URL is not configured. Set BETTER_AUTH_URL in the server environment (see .env.example) before starting the server.",
    );
  }

  // Safe diagnostic (names/booleans only): a missing or empty pair silently
  // disables Google sign-in (PROVIDER_NOT_FOUND), so say so in the logs
  // instead of hiding the configuration problem. Runs once per instance.
  const googleStatus = getGoogleOAuthStatus(env.googleClientId, env.googleClientSecret);
  if (googleStatus.enabled) {
    console.log("Google OAuth: enabled (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set).");
  } else {
    console.warn(
      `Google OAuth: disabled - missing ${googleStatus.missing.join(", ")}. Google sign-in will fail with PROVIDER_NOT_FOUND until both are set in the server environment.`,
    );
  }

  authInstance = createAuth({
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    clientUrl: env.clientUrl,
    db: getAdapterDb(),
    client: getMongoClient(),
    cookieSameSite: env.authCookieSameSite,
    googleClientId: env.googleClientId,
    googleClientSecret: env.googleClientSecret,
  });

  return authInstance;
}

export function getAuth(): AuthInstance {
  if (!authInstance) {
    throw new Error("Authentication is not initialized. Start the server so it can be initialized after the database connects.");
  }
  return authInstance;
}
