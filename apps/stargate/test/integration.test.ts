import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";

import { createStargateClient } from "@36node/stargate-sdk";
import { decodeProtectedHeader, importJWK, jwtVerify, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { createPool } from "../src/database.js";
import { createAuthServer } from "../src/server.js";

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
if (!(databaseUrl && new URL(databaseUrl).pathname.endsWith("_test"))) {
  throw new Error(
    "AUTH_TEST_DATABASE_URL must identify an isolated database ending in _test"
  );
}
const config = loadConfig({
  AUTH_DATABASE_URL: databaseUrl,
  AUTH_API_KEY: "test-api-key-".repeat(4),
  AUTH_JWT_SECRET: "test-jwt-key-".repeat(4),
  AUTH_CREDENTIAL_SECRET: "test-credential-key-".repeat(3),
  AUTH_MAX_FAILURES: "3",
});
const pool = createPool(databaseUrl);
const logs: object[] = [];
const server = createAuthServer(pool, config, (event) => logs.push(event));
let endpoint: string;
const client = (ns?: string | null) =>
  createStargateClient({ endpoint, apiKey: config.apiKey, ns });
const SCRYPT_PREFIX = /^scrypt\$/;
const password = "Valid password 123!";
const newPassword = "Another password 456!";
const unique = () => `u${randomUUID().replaceAll("-", "")}`;
const raw = (
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {}
) =>
  fetch(`${endpoint}${path}`, {
    method,
    headers: {
      "x-api-key": config.apiKey,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
beforeAll(async () => {
  await pool.query("DROP SCHEMA IF EXISTS auth CASCADE");
  execFileSync("pnpm", ["migrate"], {
    env: { ...process.env, AUTH_DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
  // Migrations are repeatable and do not reset data.
  execFileSync("pnpm", ["migrate"], {
    env: { ...process.env, AUTH_DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  await pool.end();
});

describe("real HTTP and PostgreSQL via the packaged SDK", () => {
  it("health endpoints check liveness and schema readiness", async () => {
    expect((await fetch(`${endpoint}/health/live`)).status).toBe(200);
    expect((await fetch(`${endpoint}/health/ready`)).status).toBe(200);
    expect((await raw("/v1/tenants")).status).toBe(404);
    expect((await raw("/v1/captchas", "POST", {})).status).toBe(404);
  });
  it("requires service authentication on every business operation", async () => {
    const routes = [
      ["POST", "/v1/auth/login"],
      ["POST", "/v1/auth/external"],
      ["POST", "/v1/auth/refresh"],
      ["POST", "/v1/auth/logout"],
      ["POST", "/v1/auth/password"],
      ["POST", "/v1/accounts"],
      ["GET", "/v1/accounts"],
      ["GET", "/v1/accounts/id"],
      ["PATCH", "/v1/accounts/id"],
      ["DELETE", "/v1/accounts/id"],
      ["POST", "/v1/accounts/@batchGet"],
      ["POST", "/v1/accounts/id/password"],
      ["GET", "/v1/accounts/id/sessions"],
      ["DELETE", "/v1/accounts/id/sessions"],
    ];
    for (const [method, path] of routes) {
      expect((await fetch(`${endpoint}${path}`, { method })).status).toBe(401);
    }
    expect(
      (await raw("/v1/accounts", "GET", undefined, { "x-api-key": "wrong" }))
        .status
    ).toBe(401);
  });
  it("default namespace is real isolation, preserves optional identifier uniqueness", async () => {
    const phone = "13800000000";
    const a = await client().accounts.create({ phone, password });
    expect(a.ns).toBe(null);
    expect(a.username).toBe(null);
    await expect(
      client(null).accounts.create({ phone, password })
    ).rejects.toMatchObject({
      code: "ACCOUNT_IDENTIFIER_CONFLICT",
      status: 409,
    });
    const b = await client("customer").accounts.create({ phone, password });
    expect(b.id).not.toBe(a.id);
    await expect(client("customer").accounts.get(a.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(client().accounts.get(b.id)).rejects.toMatchObject({
      status: 404,
    });
    const other = await client().accounts.create({
      username: unique(),
      password,
    });
    const another = await client().accounts.create({
      username: unique(),
      password,
    });
    expect(other.phone).toBe(null);
    expect(another.phone).toBe(null);
    const listed = await client().accounts.list();
    expect(listed.data.every((x) => x.ns === null)).toBe(true);
    expect(
      (await client().accounts.batchGet([a.id, b.id])).map((x) => x.id)
    ).toEqual([a.id]);
    expect(await client().accounts.get(a.id)).not.toHaveProperty(
      "passwordHash"
    );
  });
  it("normalizes username/email, preserves phone plus prefix", async () => {
    const ns = unique();
    const c = client(ns);
    const a = await c.accounts.create({
      email: " Person@Example.com ",
      password,
    });
    expect(a.email).toBe("person@example.com");
    await expect(
      c.accounts.create({ email: "PERSON@example.com", password })
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await c.login({ login: "PERSON@EXAMPLE.COM", password })).accountId
    ).toBe(a.id);
    const phone = await c.accounts.create({ phone: "+123456789", password });
    await c.accounts.create({ phone: "123456789", password });
    expect((await c.login({ login: "+123456789", password })).accountId).toBe(
      phone.id
    );
  });
  it("isolates refresh, bearer tokens, mutations and session operations by ns", async () => {
    const a = client(unique()),
      b = client(unique());
    const username = unique();
    const account = await a.accounts.create({ username, password });
    const token = await a.login({ login: username, password });
    await expect(
      b.refresh({ refreshKey: token.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    await expect(b.logout(token.accessToken)).rejects.toMatchObject({
      code: "ACCESS_TOKEN_INVALID",
    });
    await expect(
      b.changePassword(token.accessToken, {
        currentPassword: password,
        newPassword,
      })
    ).rejects.toMatchObject({ code: "ACCESS_TOKEN_INVALID" });
    for (const action of [
      () => b.accounts.update(account.id, { active: false }),
      () => b.accounts.delete(account.id),
      () => b.accounts.resetPassword(account.id, newPassword),
      () => b.sessions.list(account.id),
      () => b.sessions.revoke(account.id),
    ]) {
      await expect(action()).rejects.toMatchObject({ status: 404 });
    }
    expect(await a.sessions.list(account.id)).toHaveLength(1);
  });
  it("rejects malformed JSON, types, override fields and invalid pagination", async () => {
    expect(
      (await raw("/v1/accounts", "POST", { phone: "1", password, ns: "admin" }))
        .status
    ).toBe(400);
    expect((await raw("/v1/accounts", "POST", { password })).status).toBe(400);
    expect(
      (await raw("/v1/accounts", "GET", undefined, { "x-auth-ns": "" })).status
    ).toBe(400);
    expect((await raw("/v1/accounts?limit=0")).status).toBe(400);
    expect((await raw("/v1/accounts?limit=1&limit=2")).status).toBe(400);
    expect(
      (
        await fetch(`${endpoint}/v1/auth/login`, {
          method: "POST",
          headers: {
            "x-api-key": config.apiKey,
            "content-type": "application/json",
          },
          body: "{",
        })
      ).status
    ).toBe(400);
    expect(
      (
        await fetch(`${endpoint}/v1/auth/login`, {
          method: "POST",
          headers: { "x-api-key": config.apiKey },
          body: "{}",
        })
      ).status
    ).toBe(415);
    expect(
      (
        await raw("/v1/auth/login", "POST", {
          login: "x",
          password: "x".repeat(40_000),
        })
      ).status
    ).toBe(413);
  });
  it("supports account updates and rejects removal of the last identifier", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ phone: "123", password });
    await expect(
      c.accounts.update(a.id, { phone: null })
    ).rejects.toMatchObject({ code: "IDENTIFIER_REQUIRED" });
    const updated = await c.accounts.update(a.id, {
      email: "new@example.com",
      phone: null,
    });
    expect(updated.email).toBe("new@example.com");
    expect(updated.phone).toBe(null);
    const page = await c.accounts.list({ limit: 1, offset: 1 });
    expect(page.data).toHaveLength(0);
    expect(page.meta.total).toBe(1);
  });
  it("creates one account under concurrent idempotent retries, detects changed requests", async () => {
    const c = client(unique());
    const input = {
      username: unique(),
      password,
      idempotencyKey: randomUUID(),
    };
    const accounts = await Promise.all(
      Array.from({ length: 5 }, () => c.accounts.create(input))
    );
    expect(new Set(accounts.map((a) => a.id)).size).toBe(1);
    expect((await c.accounts.list()).meta.total).toBe(1);
    await expect(
      c.accounts.create({ ...input, password: newPassword })
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
  it("database enforces identifier uniqueness under concurrent creation", async () => {
    const c = client(unique());
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        c.accounts.create({ phone: "1234", password })
      )
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(3);
  });
  it("refresh keeps the key and slides expiry; logout is idempotent and revokes refresh", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const tokens = await c.login({ login: a.username!, password });
    // Age the session so that it is about to expire from inactivity.
    await pool.query(
      "UPDATE auth.sessions SET expires_at=now()+interval '1 minute' WHERE id=$1",
      [tokens.sessionId]
    );
    const before = Date.now();
    const refreshed = await c.refresh({ refreshKey: tokens.refreshKey });
    expect(refreshed.refreshKey).toBe(tokens.refreshKey);
    expect(refreshed.sessionId).toBe(tokens.sessionId);
    const slid = new Date(refreshed.refreshExpiresAt).getTime();
    expect(slid).toBeGreaterThanOrEqual(
      before + (config.sessionTtl - 60) * 1000
    );
    expect(slid).toBeLessThanOrEqual(
      Date.now() + (config.sessionTtl + 60) * 1000
    );
    const stored = await pool.query(
      "SELECT expires_at FROM auth.sessions WHERE id=$1",
      [tokens.sessionId]
    );
    expect(stored.rows[0].expires_at.toISOString()).toBe(
      refreshed.refreshExpiresAt
    );
    expect((await c.sessions.list(a.id))[0]?.expiresAt).toBe(
      refreshed.refreshExpiresAt
    );
    await c.logout(tokens.accessToken);
    await c.logout(tokens.accessToken);
    await expect(
      c.refresh({ refreshKey: tokens.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    await expect(
      c.changePassword(tokens.accessToken, {
        currentPassword: password,
        newPassword,
      })
    ).rejects.toMatchObject({ code: "ACCESS_TOKEN_INVALID" });
  });
  it("self-change preserves only current session and invalidates the old password", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const one = await c.login({ login: a.username!, password }),
      two = await c.login({ login: a.username!, password });
    await c.changePassword(one.accessToken, {
      currentPassword: password,
      newPassword,
    });
    expect((await c.sessions.list(a.id)).map((s) => s.id)).toEqual([
      one.sessionId,
    ]);
    await c.refresh({ refreshKey: one.refreshKey });
    await expect(
      c.refresh({ refreshKey: two.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    await expect(
      c.login({ login: a.username!, password })
    ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    await c.login({ login: a.username!, password: newPassword });
  });
  it("only one concurrent self-change with the old password succeeds", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const one = await c.login({ login: a.username!, password });
    const results = await Promise.allSettled([
      c.changePassword(one.accessToken, {
        currentPassword: password,
        newPassword,
      }),
      c.changePassword(one.accessToken, {
        currentPassword: password,
        newPassword: "Other password 789!",
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
  it("reset revokes all sessions and disabled/deleted accounts cannot log in", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const one = await c.login({ login: a.username!, password });
    await c.accounts.resetPassword(a.id, newPassword);
    expect(await c.sessions.list(a.id)).toHaveLength(0);
    await expect(
      c.refresh({ refreshKey: one.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    await c.accounts.update(a.id, { active: false });
    await expect(
      c.login({ login: a.username!, password: newPassword })
    ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    await c.accounts.update(a.id, { active: true });
    await c.login({ login: a.username!, password: newPassword });
    await c.accounts.delete(a.id);
    await c.accounts.delete(a.id);
    await expect(c.accounts.get(a.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      c.login({ login: a.username!, password: newPassword })
    ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    await expect(
      c.accounts.create({ username: a.username, password })
    ).rejects.toMatchObject({ status: 409 });
  });
  it("single and bulk revocation, expired sessions cannot refresh", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const one = await c.login({ login: a.username!, password }),
      two = await c.login({ login: a.username!, password });
    await c.sessions.revoke(a.id, one.sessionId);
    expect((await c.sessions.list(a.id)).map((s) => s.id)).toEqual([
      two.sessionId,
    ]);
    await pool.query(
      "UPDATE auth.sessions SET expires_at=now()-interval '1 second' WHERE id=$1",
      [two.sessionId]
    );
    await expect(
      c.refresh({ refreshKey: two.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    // A refresh attempt must not revive a session that has already expired.
    const expired = await pool.query(
      "SELECT expires_at<now() AS expired FROM auth.sessions WHERE id=$1",
      [two.sessionId]
    );
    expect(expired.rows[0].expired).toBe(true);
    await c.login({ login: a.username!, password });
    await c.sessions.revoke(a.id);
    expect(await c.sessions.list(a.id)).toHaveLength(0);
  });
  it("concurrent disable and login leave no active sessions", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    await Promise.allSettled([
      c.login({ login: a.username!, password }),
      c.accounts.update(a.id, { active: false }),
    ]);
    expect(
      (
        await pool.query("SELECT id FROM auth.sessions WHERE account_id=$1", [
          a.id,
        ])
      ).rowCount
    ).toBe(0);
  });
  it("login lock is namespace scoped, expires, and is independent of password-change lock", async () => {
    const name = unique();
    const c = client(unique());
    const _a = await c.accounts.create({ username: name, password });
    const tokens = await c.login({ login: name, password });
    for (let i = 0; i < 3; i++) {
      await expect(
        c.changePassword(tokens.accessToken, {
          currentPassword: "wrong",
          newPassword,
        })
      ).rejects.toMatchObject({ code: "CURRENT_PASSWORD_INVALID" });
    }
    await expect(
      c.changePassword(tokens.accessToken, {
        currentPassword: password,
        newPassword,
      })
    ).rejects.toMatchObject({ code: "PASSWORD_CHANGE_LOCKED" });
    await c.login({ login: name, password });
    for (let i = 0; i < 3; i++) {
      await expect(
        c.login({ login: name, password: "wrong" })
      ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    }
    await expect(c.login({ login: name, password })).rejects.toMatchObject({
      code: "LOGIN_LOCKED",
      status: 429,
    });
    const other = client(unique());
    await other.accounts.create({ username: name, password });
    await other.login({ login: name, password });
    await pool.query(
      "UPDATE auth.failures SET expires_at=now()-interval '1 second'"
    );
    await c.login({ login: name, password });
  });
  it("rejects tampered access tokens and records no plaintext secrets in logs/audit", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ username: unique(), password });
    const t = await c.login({ login: a.username!, password });
    await expect(c.logout(`${t.accessToken}x`)).rejects.toMatchObject({
      code: "ACCESS_TOKEN_INVALID",
    });
    const evidence =
      JSON.stringify(logs) +
      JSON.stringify((await pool.query("SELECT * FROM auth.audit")).rows);
    for (const secret of [
      password,
      newPassword,
      t.accessToken,
      t.refreshKey,
      config.apiKey,
      config.jwtSecret,
      config.credentialSecret,
    ]) {
      expect(evidence).not.toContain(secret);
    }
    const db = await pool.query(
      "SELECT password_hash FROM auth.accounts WHERE id=$1",
      [a.id]
    );
    expect(db.rows[0].password_hash).toMatch(SCRYPT_PREFIX);
    const sessions = await pool.query(
      "SELECT refresh_hash FROM auth.sessions WHERE id=$1",
      [t.sessionId]
    );
    expect(sessions.rows[0].refresh_hash).not.toBe(t.refreshKey);
  });
  it("rejects expired, wrong-issuer, wrong-audience and missing-scope JWTs", async () => {
    const c = client();
    const key = new TextEncoder().encode(config.jwtSecret);
    const make = (payload: Record<string, unknown>) =>
      new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).sign(key);
    const base = {
      sub: "account",
      sid: "session",
      ns: null,
      iss: "stargate-auth",
      aud: "stargate-auth",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    for (const payload of [
      { ...base, exp: 1 },
      { ...base, iss: "other" },
      { ...base, aud: "other" },
      { ...base, ns: "other" },
    ]) {
      await expect(c.logout(await make(payload))).rejects.toMatchObject({
        code: "ACCESS_TOKEN_INVALID",
      });
    }
    const { ns: unused, ...withoutNs } = base;
    expect(unused).toBe(null);
    await expect(c.logout(await make(withoutNs))).rejects.toMatchObject({
      code: "ACCESS_TOKEN_INVALID",
    });
  });
  it("rejects duplicate scope and credential headers", async () => {
    const status = await new Promise<number>((resolve) => {
      const req = httpRequest(
        `${endpoint}/v1/accounts`,
        {
          headers: {
            "x-api-key": config.apiKey,
            "x-auth-ns": ["first", "second"],
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        }
      );
      req.end();
    });
    expect(status).toBe(400);
  });
  it("keeps session invariants across concurrent refresh and logout", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ phone: "123", password });
    const t = await c.login({ login: "123", password });
    await Promise.allSettled([
      c.refresh({ refreshKey: t.refreshKey }),
      c.logout(t.accessToken),
    ]);
    expect(await c.sessions.list(a.id)).toHaveLength(0);
    await expect(c.refresh({ refreshKey: t.refreshKey })).rejects.toMatchObject(
      { code: "REFRESH_INVALID" }
    );
  });
  it("does not extend the lock after its fixed expiry or change other namespace identities", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ phone: "222", password });
    await expect(
      c.login({ login: "222", password: "bad" })
    ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    const before = await pool.query(
      "SELECT attempts,expires_at FROM auth.failures WHERE expires_at>now() ORDER BY expires_at DESC LIMIT 1"
    );
    await expect(
      c.login({ login: "222", password: "bad" })
    ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
    const after = await pool.query(
      "SELECT attempts,expires_at FROM auth.failures WHERE expires_at>now() ORDER BY expires_at DESC LIMIT 1"
    );
    expect(after.rows[0].attempts).toBe(before.rows[0].attempts + 1);
    expect(after.rows[0].expires_at).toEqual(before.rows[0].expires_at);
    expect((await c.accounts.get(a.id)).active).toBe(true);
  });
  it("rejects unchanged passwords and changing another account through request fields", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ phone: "333", password });
    const t = await c.login({ login: "333", password });
    await expect(
      c.changePassword(t.accessToken, {
        currentPassword: password,
        newPassword: password,
      })
    ).rejects.toMatchObject({ code: "PASSWORD_UNCHANGED" });
    const response = await raw(
      "/v1/auth/password",
      "POST",
      { currentPassword: password, newPassword, accountId: a.id },
      { "x-auth-ns": c.ns!, authorization: `Bearer ${t.accessToken}` }
    );
    expect(response.status).toBe(400);
  });
  it("concurrent logins create independent sessions; bulk revoke removes them all", async () => {
    const c = client(unique());
    const a = await c.accounts.create({ phone: "444", password });
    const tokens = await Promise.all(
      Array.from({ length: 12 }, () => c.login({ login: "444", password }))
    );
    expect(new Set(tokens.map((t) => t.sessionId)).size).toBe(12);
    expect(await c.sessions.list(a.id)).toHaveLength(12);
    await c.sessions.revoke(a.id);
    expect(await c.sessions.list(a.id)).toHaveLength(0);
  });
  it("OpenAPI covers every supported business operation with service auth", async () => {
    const spec = JSON.parse(
      await readFile(new URL("../openapi.json", import.meta.url), "utf8")
    );
    const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.values(methods as Record<string, unknown>).map((op) => ({
        path,
        op: op as { security: Record<string, unknown>[] },
      }))
    );
    expect(operations).toHaveLength(17);
    for (const { op } of operations.filter(
      (x) => !x.path.startsWith("/health/")
    )) {
      expect(op.security[0]).toHaveProperty("serviceKey");
    }
    const collection = await raw("/v1/accounts");
    expect(collection.headers.get("cache-control")).toBe("no-store");
    expect(collection.headers.get("x-request-id")).toBeTruthy();
    expect(collection.headers.get("access-control-allow-origin")).toBe(null);
  });
  it("fails closed when the database is unavailable while liveness stays healthy", async () => {
    const unavailable = createPool(
      "postgresql://auth:unused@127.0.0.1:1/auth_test"
    );
    const isolated = createAuthServer(unavailable, config, (event) =>
      logs.push(event)
    );
    await new Promise<void>((resolve) =>
      isolated.listen(0, "127.0.0.1", resolve)
    );
    const origin = `http://127.0.0.1:${(isolated.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${origin}/health/live`)).status).toBe(200);
      expect((await fetch(`${origin}/health/ready`)).status).toBe(503);
      const result = await fetch(`${origin}/v1/accounts`, {
        headers: { "x-api-key": config.apiKey },
      });
      expect(result.status).toBe(500);
      expect(await result.json()).toMatchObject({
        error: { code: "INTERNAL_ERROR", message: "Internal service error" },
      });
    } finally {
      await new Promise<void>((resolve) => isolated.close(() => resolve()));
      await unavailable.end();
    }
  });
  it("legacy import dry-run rolls back, preserves ids/ns/status and upgrades credentials on login", async () => {
    await pool.query("TRUNCATE auth.accounts CASCADE");
    await pool.query(
      "CREATE TABLE public.tenants(id text PRIMARY KEY,status text NOT NULL)"
    );
    await pool.query(
      "CREATE TABLE public.accounts(id text PRIMARY KEY,tenant_id text,username text,phone text,email text,status text,password_hash text,password_algorithm text,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz)"
    );
    await pool.query(
      "INSERT INTO public.tenants VALUES('default','active'),('customer','active'),('disabled','disabled')"
    );
    const salt = "abcdefghijklm",
      hash =
        salt +
        createHash("md5")
          .update(password + salt)
          .digest("hex");
    for (const [id, ns] of [
      ["legacy-1", "default"],
      ["legacy-2", "customer"],
      ["legacy-3", "disabled"],
    ]) {
      await pool.query(
        "INSERT INTO public.accounts VALUES($1,$2,'legacy',NULL,NULL,'active',$3,'legacy-md5',now(),now(),NULL)",
        [id, ns, hash]
      );
    }
    const env = {
      ...process.env,
      AUTH_DATABASE_URL: databaseUrl,
      AUTH_IMPORT_DATABASE_URL: databaseUrl,
    };
    execFileSync("pnpm", ["import:legacy"], { env, stdio: "pipe" });
    expect((await pool.query("SELECT id FROM auth.accounts")).rowCount).toBe(0);
    execFileSync("pnpm", ["import:legacy", "--apply"], { env, stdio: "pipe" });
    expect((await client().accounts.get("legacy-1")).ns).toBe(null);
    expect((await client("customer").accounts.get("legacy-2")).ns).toBe(
      "customer"
    );
    expect((await client("disabled").accounts.get("legacy-3")).active).toBe(
      false
    );
    expect((await pool.query("SELECT id FROM auth.sessions")).rowCount).toBe(0);
    await client().login({ login: "legacy", password });
    expect(
      (
        await pool.query(
          "SELECT password_algorithm FROM auth.accounts WHERE id='legacy-1'"
        )
      ).rows[0].password_algorithm
    ).toBe("scrypt");
    expect(() =>
      execFileSync("pnpm", ["import:legacy", "--apply"], { env, stdio: "pipe" })
    ).toThrow();
    expect((await pool.query("SELECT id FROM public.accounts")).rowCount).toBe(
      3
    );
    await pool.query("DROP TABLE public.accounts,public.tenants");
  }, 30_000);
});

describe("verified external identities", () => {
  it("reuses one account under concurrent login and isolates provider, client and namespace", async () => {
    const input = {
      provider: "github" as const,
      clientId: "app",
      subject: unique(),
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => client().externalLogin(input))
    );
    expect(new Set(results.map((v) => v.accountId)).size).toBe(1);
    expect(new Set(results.map((v) => v.sessionId)).size).toBe(4);
    const first = results[0]!;
    expect(
      (await client().refresh({ refreshKey: first.refreshKey })).accountId
    ).toBe(first.accountId);
    const others = await Promise.all([
      client("other").externalLogin(input),
      client().externalLogin({ ...input, clientId: "other" }),
      client().externalLogin({ ...input, provider: "google" }),
      client().externalLogin({ ...input, provider: "wechat" }),
    ]);
    expect(new Set([first, ...others].map((v) => v.accountId)).size).toBe(5);
    await client().accounts.update(first.accountId, { active: false });
    await expect(client().externalLogin(input)).rejects.toMatchObject({
      code: "LOGIN_INVALID",
    });
    await expect(
      client().refresh({ refreshKey: first.refreshKey })
    ).rejects.toMatchObject({ code: "REFRESH_INVALID" });
    await client().accounts.delete(first.accountId);
    await expect(client().externalLogin(input)).rejects.toMatchObject({
      code: "ACCOUNT_NOT_FOUND",
    });
  });

  it("rejects arbitrary providers and browser-supplied account IDs", async () => {
    for (const input of [
      { provider: "unknown", clientId: "app", subject: "123" },
      { provider: "github", clientId: "app", subject: "" },
      {
        provider: "github",
        clientId: "app",
        subject: "123",
        accountId: "victim",
      },
    ]) {
      expect((await raw("/v1/auth/external", "POST", input)).status).toBe(400);
    }
  });
});

describe("asymmetric access tokens", () => {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const servers: ReturnType<typeof createAuthServer>[] = [];
  /** A second service on the same database, as during a key migration. */
  async function start(env: Record<string, string | undefined>) {
    const other = createAuthServer(
      pool,
      loadConfig({
        AUTH_DATABASE_URL: databaseUrl,
        AUTH_API_KEY: config.apiKey,
        AUTH_CREDENTIAL_SECRET: config.credentialSecret,
        ...env,
      }),
      (event) => logs.push(event)
    );
    servers.push(other);
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    return (ns?: string | null) =>
      createStargateClient({ endpoint: url, apiKey: config.apiKey, ns });
  }
  afterAll(async () => {
    for (const other of servers) {
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  it("signs with ES256 and serves the public key that verifies it", async () => {
    const es256 = await start({ AUTH_JWT_PRIVATE_KEY: privateKey });
    const c = es256("keys");
    const username = unique();
    await c.accounts.create({ username, password });
    const t = await c.login({ login: username, password });
    const { keys } = await c.jwks();
    expect(keys).toHaveLength(1);
    expect(decodeProtectedHeader(t.accessToken)).toMatchObject({
      alg: "ES256",
      kid: keys[0]?.kid,
    });
    expect(JSON.stringify(keys)).not.toContain('"d"');
    const { payload } = await jwtVerify(
      t.accessToken,
      await importJWK(keys[0] as Parameters<typeof importJWK>[0], "ES256"),
      { issuer: "stargate-auth", audience: "stargate-auth" }
    );
    expect(payload).toMatchObject({
      sub: t.accountId,
      sid: t.sessionId,
      ns: "keys",
    });
    // The token is accepted back by the service that issued it.
    await expect(c.logout(t.accessToken)).resolves.toBeUndefined();
    await expect(c.refresh({ refreshKey: t.refreshKey })).rejects.toMatchObject(
      { code: "REFRESH_INVALID" }
    );
  });
  it("serves no keys when tokens are signed with the shared secret", async () => {
    expect(await client().jwks()).toEqual({ keys: [] });
    expect(
      (await raw("/v1/auth/jwks", "GET", undefined, { "x-api-key": "x" }))
        .status
    ).toBe(401);
  });
  it("accepts HS256 tokens during migration and rejects them afterwards", async () => {
    const username = unique();
    await client("keys").accounts.create({ username, password });
    // Issued by the symmetric service before the migration.
    const before = await client("keys").login({ login: username, password });
    const second = await client("keys").login({ login: username, password });
    expect(decodeProtectedHeader(before.accessToken).alg).toBe("HS256");
    const transition = await start({
      AUTH_JWT_SECRET: config.jwtSecret,
      AUTH_JWT_PRIVATE_KEY: privateKey,
    });
    // Refresh keys are not JWTs: the session survives and gets an ES256 token.
    const refreshed = await transition("keys").refresh({
      refreshKey: before.refreshKey,
    });
    expect(decodeProtectedHeader(refreshed.accessToken).alg).toBe("ES256");
    await expect(
      transition("keys").logout(before.accessToken)
    ).resolves.toBeUndefined();
    const after = await start({ AUTH_JWT_PRIVATE_KEY: privateKey });
    await expect(
      after("keys").logout(second.accessToken)
    ).rejects.toMatchObject({ code: "ACCESS_TOKEN_INVALID" });
    // And the symmetric service rejects ES256 tokens.
    await expect(
      client("keys").logout(refreshed.accessToken)
    ).rejects.toMatchObject({ code: "ACCESS_TOKEN_INVALID" });
  });
});
