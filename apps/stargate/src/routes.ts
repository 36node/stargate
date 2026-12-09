import type { IncomingMessage } from "node:http";

import { fail } from "./errors.js";
import type { AuthService, Context } from "./service.js";
import { pagination } from "./validation.js";
export async function jsonBody(req: IncomingMessage): Promise<unknown> {
  if (
    req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    return fail("CONTENT_TYPE_INVALID", 415);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 32_768) {
      return fail("BODY_TOO_LARGE", 413);
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return fail("JSON_INVALID");
  }
}
type Request = {
  ctx: Context;
  req: IncomingMessage;
  url: URL;
  id: string;
  token?: string;
};
type Route = {
  method: string;
  path: RegExp;
  name: string;
  status: number;
  run: (request: Request) => Promise<unknown>;
};
const EXTERNAL_LOGIN = /^\/v1\/auth\/external$/;
const ROUTE_0 = /^\/v1\/auth\/login$/;
const ROUTE_1 = /^\/v1\/auth\/refresh$/;
const ROUTE_2 = /^\/v1\/auth\/logout$/;
const ROUTE_3 = /^\/v1\/auth\/password$/;
const JWKS = /^\/v1\/auth\/jwks$/;
const ROUTE_4 = /^\/v1\/accounts$/;
const ROUTE_5 = /^\/v1\/accounts\/@batchGet$/;
const ROUTE_6 = /^\/v1\/accounts\/([^/]+)$/;
const ROUTE_7 = /^\/v1\/accounts\/([^/]+)\/password$/;
const ROUTE_8 = /^\/v1\/accounts\/([^/]+)\/sessions$/;
export function routes(service: AuthService): Route[] {
  return [
    {
      method: "POST",
      path: EXTERNAL_LOGIN,
      name: "login.external",
      status: 200,
      run: async ({ ctx, req }) =>
        service.externalLogin(ctx, await jsonBody(req)),
    },
    {
      method: "POST",
      path: ROUTE_0,
      name: "login",
      status: 200,
      run: async ({ ctx, req }) => service.login(ctx, await jsonBody(req)),
    },
    {
      method: "POST",
      path: ROUTE_1,
      name: "refresh",
      status: 200,
      run: async ({ ctx, req }) => service.refresh(ctx, await jsonBody(req)),
    },
    {
      method: "POST",
      path: ROUTE_2,
      name: "logout",
      status: 204,
      run: ({ ctx, token }) => service.logout(ctx, token),
    },
    {
      method: "POST",
      path: ROUTE_3,
      name: "password.change",
      status: 204,
      run: async ({ ctx, req, token }) =>
        service.changePassword(ctx, token, await jsonBody(req)),
    },
    {
      method: "GET",
      path: JWKS,
      name: "jwks",
      status: 200,
      run: () => Promise.resolve(service.jwks()),
    },
    {
      method: "POST",
      path: ROUTE_4,
      name: "account.create",
      status: 201,
      run: async ({ ctx, req }) =>
        service.createAccount(ctx, await jsonBody(req)),
    },
    {
      method: "GET",
      path: ROUTE_4,
      name: "account.list",
      status: 200,
      run: ({ ctx, url }) => {
        const { limit, offset } = pagination(url.searchParams);
        return service.listAccounts(ctx, limit, offset);
      },
    },
    {
      method: "POST",
      path: ROUTE_5,
      name: "account.batch",
      status: 200,
      run: async ({ ctx, req }) => service.batchGet(ctx, await jsonBody(req)),
    },
    {
      method: "GET",
      path: ROUTE_6,
      name: "account.get",
      status: 200,
      run: ({ ctx, id }) => service.getAccount(ctx, id),
    },
    {
      method: "PATCH",
      path: ROUTE_6,
      name: "account.patch",
      status: 200,
      run: async ({ ctx, id, req }) =>
        service.patchAccount(ctx, id, await jsonBody(req)),
    },
    {
      method: "DELETE",
      path: ROUTE_6,
      name: "account.delete",
      status: 204,
      run: ({ ctx, id }) => service.deleteAccount(ctx, id),
    },
    {
      method: "POST",
      path: ROUTE_7,
      name: "password.reset",
      status: 204,
      run: async ({ ctx, id, req }) =>
        service.resetPassword(ctx, id, await jsonBody(req)),
    },
    {
      method: "GET",
      path: ROUTE_8,
      name: "session.list",
      status: 200,
      run: ({ ctx, id }) => service.listSessions(ctx, id),
    },
    {
      method: "DELETE",
      path: ROUTE_8,
      name: "session.revoke",
      status: 204,
      run: ({ ctx, id, url }) => {
        const ids = url.searchParams.getAll("sessionId");
        if (
          ids.length > 1 ||
          (ids.length === 1 && (!ids[0] || ids[0].length > 128))
        ) {
          return fail("SESSION_ID_INVALID");
        }
        return service.revokeSessions(ctx, id, ids[0]);
      },
    },
  ];
}
