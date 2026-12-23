import assert from "node:assert/strict";
import { test } from "node:test";

import { buildEnv } from "../src/config/env.js";
import { registerGracefulShutdown } from "../src/server.js";

function baseProdEnv(): Record<string, string | undefined> {
  return {
    NODE_ENV: "production",
    CLIENT_URL: "https://krishihaat.example.com",
    BETTER_AUTH_URL: "https://api.krishihaat.example.com",
    SERVER_URL: "https://api.krishihaat.example.com",
    MONGODB_URI: "mongodb+srv://user:REDACTED@cluster.example.mongodb.net/krishihaat",
    BETTER_AUTH_SECRET: "a-strong-secret-value",
  };
}

test("buildEnv allows development defaults for local URLs", () => {
  const env = buildEnv({ NODE_ENV: "development" });
  assert.equal(env.nodeEnv, "development");
  assert.equal(env.clientUrl, "http://localhost:3000");
  assert.equal(env.betterAuthUrl, undefined);
  assert.equal(env.serverUrl, undefined);
  assert.equal(env.mongodbUri, undefined);
  assert.equal(env.betterAuthSecret, undefined);
});

test("buildEnv requires critical URLs/secrets in production", () => {
  const required: Array<keyof ReturnType<typeof baseProdEnv>> = [
    "CLIENT_URL",
    "BETTER_AUTH_URL",
    "SERVER_URL",
    "MONGODB_URI",
    "BETTER_AUTH_SECRET",
  ];

  for (const key of required) {
    const source = baseProdEnv();
    delete source[key];
    assert.throws(
      () => buildEnv(source),
      (error: unknown) => error instanceof Error && error.message.includes(key) && error.message.includes("required in production"),
      `expected ${key} to be required`,
    );
  }
});

test("buildEnv rejects localhost/invalid public URLs in production", () => {
  const badCases = [
    { key: "CLIENT_URL", value: "http://localhost:3000" },
    { key: "CLIENT_URL", value: "http://127.0.0.1:3000" },
    { key: "BETTER_AUTH_URL", value: "https://localhost:5000" },
    { key: "SERVER_URL", value: "https://127.0.0.1:5000" },
    { key: "CLIENT_URL", value: "not-a-url" },
  ] as const;

  for (const bad of badCases) {
    const source = { ...baseProdEnv(), [bad.key]: bad.value };
    assert.throws(
      () => buildEnv(source),
      (error: unknown) => error instanceof Error && !error.message.includes("REDACTED") && (error.message.includes(bad.key) || error.message.toLowerCase().includes("invalid")),
      `expected ${bad.key}=${bad.value} to fail`,
    );
  }
});

test("buildEnv prefers SERVER_URL and still reads the old SERVER_PUBLIC_URL", () => {
  const fromNewName = buildEnv(baseProdEnv());
  assert.equal(fromNewName.serverUrl, "https://api.krishihaat.example.com");

  const legacySource = baseProdEnv();
  legacySource.SERVER_PUBLIC_URL = "https://legacy.krishihaat.example.com";
  delete (legacySource as Partial<ReturnType<typeof baseProdEnv>>).SERVER_URL;
  assert.equal(buildEnv(legacySource).serverUrl, "https://legacy.krishihaat.example.com");

  // The current name wins when both are set.
  const both = { ...legacySource, SERVER_URL: "https://new.krishihaat.example.com" };
  assert.equal(buildEnv(both).serverUrl, "https://new.krishihaat.example.com");
});

test("buildEnv keeps optional integrations optional", () => {
  const env = buildEnv({
    ...baseProdEnv(),
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    GEMINI_API_KEY: undefined,
    IMGBB_API_KEY: undefined,
    SSLCOMMERZ_STORE_ID: undefined,
    SSLCOMMERZ_STORE_PASSWORD: undefined,
  });
  assert.equal(env.googleClientId, undefined);
  assert.equal(env.geminiApiKey, undefined);
  assert.equal(env.imgbbApiKey, undefined);
  assert.equal(env.sslCommerzStoreId, undefined);
});

test("buildEnv treats blank Google credentials as missing", () => {
  const blank = buildEnv({ ...baseProdEnv(), GOOGLE_CLIENT_ID: "   ", GOOGLE_CLIENT_SECRET: "" });
  assert.equal(blank.googleClientId, undefined);
  assert.equal(blank.googleClientSecret, undefined);

  const set = buildEnv({
    ...baseProdEnv(),
    GOOGLE_CLIENT_ID: "  test-client-id  ",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
  });
  assert.equal(set.googleClientId, "test-client-id");
  assert.equal(set.googleClientSecret, "test-client-secret");
});

test("registerGracefulShutdown shuts down once and closes server/db", async () => {
  let closeCalls = 0;
  let disconnectCalls = 0;
  let exitCode: number | undefined;
  const handlers = new Map<string, () => void>();

  const fakeServer = {
    address: () => ({ port: 1234 }),
    listening: true,
    close: (cb?: (err?: Error) => void) => { closeCalls++; cb?.(); },
  } as unknown as import("node:http").Server;

  const handle = registerGracefulShutdown(fakeServer, {
    disconnect: async () => { disconnectCalls++; },
    exit: (code) => { exitCode = code; },
    onSignal: (signal, handler) => { handlers.set(signal, handler); },
    offSignal: () => {},
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });

  assert.equal(handle.isShuttingDown(), false);
  assert.ok(handlers.has("SIGTERM"));
  assert.ok(handlers.has("SIGINT"));

  await Promise.all([handle.shutdown("SIGTERM"), handle.shutdown("SIGTERM")]);
  assert.equal(closeCalls, 1);
  assert.equal(disconnectCalls, 1);
  assert.equal(exitCode, 0);
  assert.equal(handle.isShuttingDown(), true);
});

test("registerGracefulShutdown forces exit after grace timeout (does not hang)", async () => {
  let disconnectCalls = 0;
  let exitCode: number | undefined;
  const warnings: string[] = [];

  const fakeServer = {
    address: () => ({ port: 1234 }),
    listening: true,
    close: (_cb?: (err?: Error) => void) => {
      // never calls callback (simulates hung in-flight request)
    },
  } as unknown as import("node:http").Server;

  const handle = registerGracefulShutdown(fakeServer, {
    timeoutMs: 20,
    disconnect: async () => { disconnectCalls++; },
    exit: (code) => { exitCode = code; },
    onSignal: () => {},
    offSignal: () => {},
    logger: { log: () => {}, warn: (msg: string) => { warnings.push(msg); }, error: () => {} },
  });

  await handle.shutdown("SIGTERM");
  assert.equal(disconnectCalls, 1);
  assert.equal(exitCode, 1);
  assert.ok(warnings.some((m) => m.includes("timed out")));
  assert.ok(warnings.some((m) => m.toLowerCase().includes("not have finished")));
});
