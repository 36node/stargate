import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import type { Pool } from "pg";

import type { Config } from "./config.js";
import { equal } from "./crypto.js";
import { AuthError, fail } from "./errors.js";
import { routes } from "./routes.js";
import { AuthService } from "./service.js";
import { parseNs } from "./validation.js";

function singleHeader(req: IncomingMessage, name: string) {
  if ((req.headersDistinct[name]?.length ?? 0) > 1) {
    return fail("HEADER_INVALID");
  }
  const value = req.headers[name];
  if (Array.isArray(value)) {
    return fail("HEADER_INVALID");
  }
  return value;
}
function send(res: ServerResponse, status: number, body?: unknown) {
  res.statusCode = status;
  if (body !== undefined) {
    res.setHeader("content-type", "application/json; charset=utf-8");
  }
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
function errorResponse(error: unknown, requestId: string) {
  if (error instanceof AuthError) {
    return {
      status: error.status,
      body: { error: { code: error.code, message: error.message }, requestId },
    };
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  ) {
    return {
      status: 409,
      body: {
        error: {
          code: "ACCOUNT_IDENTIFIER_CONFLICT",
          message: "Login identifier already exists in this namespace",
        },
        requestId,
      },
    };
  }
  return {
    status: 500,
    body: {
      error: { code: "INTERNAL_ERROR", message: "Internal service error" },
      requestId,
    },
  };
}
function accountId(raw: string | undefined) {
  if (raw === undefined) {
    return "";
  }
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return fail("ACCOUNT_ID_INVALID");
  }
  if (!id || id.length > 128) {
    return fail("ACCOUNT_ID_INVALID");
  }
  return id;
}
async function health(pool: Pool, path: string) {
  if (path === "/health/live") {
    return { status: 200, body: { ok: true } };
  }
  try {
    await pool.query("SELECT 1 FROM auth.accounts LIMIT 1");
    await pool.query("SELECT 1 FROM auth.external_identities LIMIT 1");
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 503, body: { ok: false } };
  }
}
function authenticate(req: IncomingMessage, config: Config, requestId: string) {
  if (!equal(singleHeader(req, "x-api-key") ?? "", config.apiKey)) {
    return fail("API_KEY_INVALID", 401);
  }
  const ctx = { ns: parseNs(singleHeader(req, "x-auth-ns")), requestId };
  const authorization = singleHeader(req, "authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : undefined;
  return { ctx, token };
}
function errorName(error: unknown) {
  return error instanceof Error ? error.name : "UnknownError";
}
export function createAuthServer(
  pool: Pool,
  config: Config,
  log: (event: object) => void = (event) => console.log(JSON.stringify(event))
) {
  const handlers = routes(new AuthService(pool, config));
  const server = createServer(async (req, res) => {
    const requestId = randomUUID(),
      started = Date.now();
    res.setHeader("x-request-id", requestId);
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    let route = "unknown";
    try {
      const url = new URL(req.url ?? "/", "http://internal");
      if (
        req.method === "GET" &&
        ["/health/live", "/health/ready"].includes(url.pathname)
      ) {
        route = url.pathname;
        const result = await health(pool, url.pathname);
        return send(res, result.status, result.body);
      }
      const { ctx, token } = authenticate(req, config, requestId);
      const handler = handlers.find(
        (h) => h.method === req.method && h.path.test(url.pathname)
      );
      if (!handler) {
        return fail("NOT_FOUND", 404);
      }
      route = handler.name;
      const id = accountId(handler.path.exec(url.pathname)?.[1]);
      return send(
        res,
        handler.status,
        await handler.run({ ctx, req, url, id, token })
      );
    } catch (error) {
      const result = errorResponse(error, requestId);
      if (result.status === 500) {
        log({
          event: "request.failed",
          requestId,
          route,
          errorType: errorName(error),
        });
      }
      send(res, result.status, result.body);
    } finally {
      log({
        event: "request",
        requestId,
        route,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 50;
  return server;
}
