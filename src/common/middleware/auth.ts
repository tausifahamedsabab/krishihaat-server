import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

import { env } from "../../config/env.js";
import { JWT_ALGORITHM } from "../../config/auth.js";
import { findAuthUserById } from "../../modules/users/user.model.js";
import type { AuthenticatedUser } from "../../modules/users/user.types.js";

/* eslint-disable @typescript-eslint/no-namespace */
declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
/* eslint-enable @typescript-eslint/no-namespace */

export interface VerifyTokenOptions {
  jwks?: JWTVerifyGetKey;
  issuer?: string;
  audience?: string;
  getUserById?: (id: string) => Promise<AuthenticatedUser | null>;
}

type RemoteJwks = ReturnType<typeof createRemoteJWKSet>;

let remoteJwks: RemoteJwks | null = null;

function getRemoteJwks(): RemoteJwks | null {
  if (!env.betterAuthUrl) {
    return null;
  }
  remoteJwks ??= createRemoteJWKSet(new URL(`${env.betterAuthUrl}/api/auth/jwks`));
  return remoteJwks;
}

function unauthorized(res: Response): void {
  res.status(401).json({ success: false, message: "Unauthorized" });
}

function getBearerToken(req: Request): string | null {
  const header = req.get("authorization") ?? "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) {
    return null;
  }
  return token;
}

/**
 * Verifies a Bearer JWT (Better Auth JWKS) and resolves the DB-backed user.
 * Returns null for missing/invalid/expired tokens or unknown users.
 * Does not write an HTTP response.
 */
export async function authenticateRequest(
  req: Request,
  options: VerifyTokenOptions = {},
): Promise<AuthenticatedUser | null> {
  const token = getBearerToken(req);
  if (!token) {
    return null;
  }

  const jwks = options.jwks ?? getRemoteJwks();
  const issuer = options.issuer ?? env.betterAuthUrl;
  const audience = options.audience ?? env.betterAuthUrl;
  const getUserById = options.getUserById ?? findAuthUserById;

  if (!jwks || !issuer || !audience) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience,
      algorithms: [JWT_ALGORITHM],
    });

    if (!payload.sub) {
      return null;
    }

    const user = await getUserById(payload.sub);
    return user ?? null;
  } catch {
    return null;
  }
}

export function createVerifyToken(options: VerifyTokenOptions = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const user = await authenticateRequest(req, options);
    if (!user) {
      unauthorized(res);
      return;
    }

    req.user = user;
    next();
  };
}

export const verifyToken = createVerifyToken();
