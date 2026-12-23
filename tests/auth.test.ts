import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import {
  buildGoogleSocialProvider,
  getGoogleOAuthStatus,
  resolveSignupRole,
  userAdditionalFields,
  validatePasswordComplexity,
} from "../src/config/auth.js";
import { createVerifyToken } from "../src/common/middleware/auth.js";
import { verifyAdmin, verifyBuyer, verifyOperator, verifyUser } from "../src/common/middleware/roles.js";
import { UserModel } from "../src/modules/users/user.model.js";
import { pickAllowedProfileUpdates, setUserRole } from "../src/modules/users/user.service.js";
import type { AuthenticatedUser } from "../src/modules/users/user.types.js";

const ISSUER = "http://localhost:5000";
const AUDIENCE = ISSUER;
const KID = "test-key";

const usersById: Record<string, AuthenticatedUser> = {
  "user-1": {
    id: "user-1",
    name: "Buyer One",
    email: "buyer@example.com",
    image: null,
    phone: null,
    district: null,
    address: null,
    farmName: null,
    role: "user",
    isVerified: false,
  },
  "operator-pending": {
    id: "operator-pending",
    name: "Pending Operator",
    email: "pending@example.com",
    image: null,
    phone: null,
    district: null,
    address: null,
    farmName: "Pending Farms",
    role: "operator",
    isVerified: false,
  },
  "operator-1": {
    id: "operator-1",
    name: "Verified Operator",
    email: "operator@example.com",
    image: null,
    phone: null,
    district: null,
    address: null,
    farmName: "Barind Mango Growers",
    role: "operator",
    isVerified: true,
  },
  "admin-1": {
    id: "admin-1",
    name: "Admin One",
    email: "admin@example.com",
    image: null,
    phone: null,
    district: null,
    address: null,
    farmName: null,
    role: "admin",
    isVerified: true,
  },
};

async function setupAuthTestApp() {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA");
  const publicJwk = await exportJWK(publicKey);
  const jwks = createLocalJWKSet({
    keys: [{ ...publicJwk, kid: KID, alg: "EdDSA", use: "sig" }],
  });

  const verifyToken = createVerifyToken({
    jwks,
    issuer: ISSUER,
    audience: AUDIENCE,
    getUserById: async (id) => usersById[id] ?? null,
  });

  const testApp = express();
  testApp.get("/user", verifyToken, verifyUser, (req, res) => {
    res.status(200).json({ success: true, userId: req.user?.id, role: req.user?.role });
  });
  testApp.get("/operator", verifyToken, verifyOperator, (_req, res) => {
    res.status(200).json({ success: true });
  });
  testApp.get("/admin", verifyToken, verifyAdmin, (_req, res) => {
    res.status(200).json({ success: true });
  });
  testApp.get("/buyer", verifyToken, verifyBuyer, (_req, res) => {
    res.status(200).json({ success: true });
  });

  async function signToken(subject: string, options: { expiresIn?: string; issuer?: string } = {}) {
    return new SignJWT({ email: "someone@example.com" })
      .setProtectedHeader({ alg: "EdDSA", kid: KID })
      .setSubject(subject)
      .setIssuer(options.issuer ?? ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime(options.expiresIn ?? "15m")
      .sign(privateKey);
  }

  const server = testApp.listen(0);
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    signToken,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error?: Error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

test("missing token returns 401", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const response = await fetch(`${ctx.baseUrl}/user`);
    assert.equal(response.status, 401);
  } finally {
    await ctx.close();
  }
});

test("garbage token returns 401", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const response = await fetch(`${ctx.baseUrl}/user`, {
      headers: { Authorization: "Bearer not-a-real-jwt" },
    });
    assert.equal(response.status, 401);
  } finally {
    await ctx.close();
  }
});

test("expired token returns 401", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const token = await ctx.signToken("user-1", { expiresIn: "-1m" });
    const response = await fetch(`${ctx.baseUrl}/user`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
  } finally {
    await ctx.close();
  }
});

test("token from a wrong issuer returns 401", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const token = await ctx.signToken("user-1", { issuer: "https://evil.example.com" });
    const response = await fetch(`${ctx.baseUrl}/user`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
  } finally {
    await ctx.close();
  }
});

test("token for an unknown user returns 401", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const token = await ctx.signToken("ghost");
    const response = await fetch(`${ctx.baseUrl}/user`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
  } finally {
    await ctx.close();
  }
});

test("valid buyer token passes verifyUser but not operator/admin", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const token = await ctx.signToken("user-1");
    const headers = { Authorization: `Bearer ${token}` };

    assert.equal((await fetch(`${ctx.baseUrl}/user`, { headers })).status, 200);
    assert.equal((await fetch(`${ctx.baseUrl}/operator`, { headers })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/admin`, { headers })).status, 403);
  } finally {
    await ctx.close();
  }
});

test("unverified operator is rejected with 403", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const token = await ctx.signToken("operator-pending");
    const response = await fetch(`${ctx.baseUrl}/operator`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 403);
  } finally {
    await ctx.close();
  }
});

test("verified operator and admin pass their respective guards", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const operatorToken = await ctx.signToken("operator-1");
    assert.equal(
      (await fetch(`${ctx.baseUrl}/operator`, {
        headers: { Authorization: `Bearer ${operatorToken}` },
      })).status,
      200,
    );

    const adminToken = await ctx.signToken("admin-1");
    assert.equal(
      (await fetch(`${ctx.baseUrl}/admin`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })).status,
      200,
    );
  } finally {
    await ctx.close();
  }
});

test("only buyers pass the order guard", async () => {
  const ctx = await setupAuthTestApp();
  try {
    const buyerToken = await ctx.signToken("user-1");
    assert.equal(
      (await fetch(`${ctx.baseUrl}/buyer`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      })).status,
      200,
    );

    for (const subject of ["operator-1", "admin-1"]) {
      const token = await ctx.signToken(subject);
      const response = await fetch(`${ctx.baseUrl}/buyer`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 403);
      const body = (await response.json()) as { message?: string };
      assert.match(body.message ?? "", /Only buyers can place orders/);
    }
  } finally {
    await ctx.close();
  }
});

test("signup account type only ever yields user or operator", () => {
  assert.equal(resolveSignupRole("operator"), "operator");
  assert.equal(resolveSignupRole("user"), "user");
  // Anything else - including a forged admin request - is a buyer.
  assert.equal(resolveSignupRole("admin"), "user");
  assert.equal(resolveSignupRole("superadmin"), "user");
  assert.equal(resolveSignupRole(undefined), "user");
  assert.equal(resolveSignupRole(null), "user");
});

test("google oauth is enabled only when both credentials are present", () => {
  assert.deepEqual(getGoogleOAuthStatus("client-id", "client-secret"), {
    enabled: true,
    missing: [],
  });
  // Surrounding whitespace is trimmed, not treated as missing.
  assert.equal(getGoogleOAuthStatus("  client-id  ", " client-secret ").enabled, true);
});

test("google oauth is disabled when the client id is missing", () => {
  for (const clientId of [undefined, null, "", "   "]) {
    const status = getGoogleOAuthStatus(clientId, "client-secret");
    assert.equal(status.enabled, false);
    assert.deepEqual(status.missing, ["GOOGLE_CLIENT_ID"]);
  }
});

test("google oauth is disabled when the client secret is missing", () => {
  for (const clientSecret of [undefined, null, "", " \t "]) {
    const status = getGoogleOAuthStatus("client-id", clientSecret);
    assert.equal(status.enabled, false);
    assert.deepEqual(status.missing, ["GOOGLE_CLIENT_SECRET"]);
  }
});

test("google oauth reports both names when both credentials are missing or blank", () => {
  assert.deepEqual(getGoogleOAuthStatus(undefined, undefined).missing, [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
  ]);
  assert.deepEqual(getGoogleOAuthStatus("  ", "").missing, ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
  // The diagnostic carries names only - never credential material.
  const status = getGoogleOAuthStatus("secret-looking-id", "");
  assert.equal(JSON.stringify(status).includes("secret-looking-id"), false);
});

test("google provider is registered only when both credentials are present", () => {
  assert.deepEqual(buildGoogleSocialProvider(" client-id ", " client-secret "), {
    google: { clientId: "client-id", clientSecret: "client-secret" },
  });
  assert.equal(buildGoogleSocialProvider(undefined, "client-secret"), undefined);
  assert.equal(buildGoogleSocialProvider("client-id", undefined), undefined);
  assert.equal(buildGoogleSocialProvider("", ""), undefined);
  assert.equal(buildGoogleSocialProvider("   ", "client-secret"), undefined);
  assert.equal(buildGoogleSocialProvider("client-id", "   "), undefined);
});

test("role and isVerified are server-owned additional fields with safe defaults", () => {
  assert.equal(userAdditionalFields.role.input, false);
  assert.equal(userAdditionalFields.role.defaultValue, "user");
  assert.equal(userAdditionalFields.isVerified.input, false);
  assert.equal(userAdditionalFields.isVerified.defaultValue, false);
  assert.equal(userAdditionalFields.farmName.input, true);
});

test("user model defaults new documents to role user and unverified", () => {
  const user = new UserModel({ name: "Test User", email: "test@example.com" });
  assert.equal(user.role, "user");
  assert.equal(user.isVerified, false);
  assert.equal(user.emailVerified, false);
});

test("password complexity requires 6+ characters with upper and lower case", () => {
  assert.equal(validatePasswordComplexity("Abcdef1"), null);
  assert.ok(validatePasswordComplexity("Ab1") !== null);
  assert.ok(validatePasswordComplexity("abcdef") !== null);
  assert.ok(validatePasswordComplexity("ABCDEF") !== null);
  assert.ok(validatePasswordComplexity(123456) !== null);
});

test("profile updates only pick allowed fields (role/isVerified can never be set)", () => {
  const updates = pickAllowedProfileUpdates({
    name: "New Name",
    phone: "0123456789",
    role: "admin",
    isVerified: true,
    email: "attacker@example.com",
  });
  assert.deepEqual(updates, { name: "New Name", phone: "0123456789" });
});

test("setUserRole rejects invalid roles before touching the database", async () => {
  await assert.rejects(
    setUserRole("507f1f77bcf86cd799439011", "superadmin" as never),
    /Role must be one of/,
  );
});
