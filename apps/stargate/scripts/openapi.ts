import { readFile, writeFile } from "node:fs/promises";

import { z } from "zod";

import {
  batch,
  changePassword,
  createAccount,
  externalLogin,
  login,
  patchAccount,
  refresh,
  resetPassword,
} from "../src/validation.js";

const str = { type: "string" };
const nullable = { type: ["string", "null"] };
const date = { type: "string", format: "date-time" };
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties)
) => ({ type: "object", properties, required, additionalProperties: false });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const array = (name: string) => ({ type: "array", items: ref(name) });
const schemas: Record<string, unknown> = {
  Account: object({
    id: str,
    ns: nullable,
    username: nullable,
    phone: nullable,
    email: nullable,
    active: { type: "boolean" },
    createdAt: date,
    updatedAt: date,
  }),
  Tokens: object({
    accountId: str,
    ns: nullable,
    sessionId: str,
    accessToken: str,
    accessTokenExpiresAt: date,
    refreshKey: str,
    refreshExpiresAt: date,
  }),
  Session: object({ id: str, createdAt: date, expiresAt: date }),
  AccountCollection: object({
    data: array("Account"),
    meta: object({
      limit: { type: "integer" },
      offset: { type: "integer" },
      total: { type: "integer" },
    }),
  }),
  Error: object({ error: object({ code: str, message: str }), requestId: str }),
  Health: object({ ok: { type: "boolean" } }),
  Jwk: object({
    kty: { type: "string", enum: ["EC"] },
    crv: { type: "string", enum: ["P-256"] },
    x: str,
    y: str,
    kid: str,
    alg: { type: "string", enum: ["ES256"] },
    use: { type: "string", enum: ["sig"] },
  }),
  Jwks: object({ keys: array("Jwk") }),
};
for (const [name, schema] of Object.entries({
  CreateAccountInput: createAccount,
  PatchAccountInput: patchAccount,
  LoginInput: login,
  ExternalLoginInput: externalLogin,
  RefreshInput: refresh,
  ChangePasswordInput: changePassword,
  ResetPasswordInput: resetPassword,
  BatchInput: batch,
})) {
  schemas[name] = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  });
}
const paths: Record<string, Record<string, unknown>> = {};
// Zod refinements need explicit JSON Schema representation.
Object.assign(schemas.CreateAccountInput as object, {
  anyOf: ["username", "phone", "email"].map((name) => ({
    required: [name],
    properties: { [name]: { type: "string" } },
  })),
});
Object.assign(schemas.PatchAccountInput as object, { minProperties: 1 });
// biome-ignore lint/nursery/useMaxParams: compact declarative operation table
function operation(
  method: string,
  path: string,
  id: string,
  summary: string,
  response: unknown,
  status = 200,
  input?: string,
  bearer = false,
  parameters: unknown[] = []
) {
  const publicHealth = path.startsWith("/health/");
  const params = [...parameters];
  if (!publicHealth) {
    params.push({
      name: "x-auth-ns",
      in: "header",
      required: false,
      schema: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        pattern: "^[a-zA-Z0-9][a-zA-Z0-9._:-]*$",
      },
      description: "Omit for the default null namespace. Never a wildcard.",
    });
  }
  if (path.includes("{accountId}")) {
    params.push({ name: "accountId", in: "path", required: true, schema: str });
  }
  const error = {
    description:
      "Typed error; status distinguishes invalid input, credentials, missing account, conflict, lockout or internal failure",
    content: { "application/json": { schema: ref("Error") } },
  };
  const responses: Record<string, unknown> = {
    [status]: {
      description: "Success",
      ...(status === 204
        ? {}
        : { content: { "application/json": { schema: response } } }),
    },
  };
  if (publicHealth) {
    if (path.endsWith("ready")) {
      responses["503"] = {
        description: "Database or schema not ready",
        content: { "application/json": { schema: ref("Health") } },
      };
    }
  } else {
    for (const code of [400, 401, 404, 409, 413, 415, 429, 500]) {
      responses[code] = error;
    }
  }
  paths[path] ??= {};
  paths[path][method] = {
    operationId: id,
    summary,
    security: publicHealth
      ? []
      : [bearer ? { serviceKey: [], accessToken: [] } : { serviceKey: [] }],
    parameters: params,
    responses,
    ...(input
      ? {
          requestBody: {
            required: true,
            content: { "application/json": { schema: ref(input) } },
          },
        }
      : {}),
  };
}
operation("get", "/health/live", "live", "Process health", ref("Health"));
operation(
  "get",
  "/health/ready",
  "ready",
  "PostgreSQL and schema readiness",
  ref("Health")
);
operation(
  "post",
  "/v1/auth/login",
  "login",
  "Validate credentials and create session",
  ref("Tokens"),
  200,
  "LoginInput"
);
operation(
  "get",
  "/v1/auth/jwks",
  "jwks",
  "Public keys that verify access tokens; empty when tokens use the shared secret",
  ref("Jwks")
);
operation(
  "post",
  "/v1/auth/refresh",
  "refresh",
  "Issue access token and extend the session idle timeout",
  ref("Tokens"),
  200,
  "RefreshInput"
);
operation(
  "post",
  "/v1/auth/logout",
  "logout",
  "Revoke current session",
  null,
  204,
  undefined,
  true
);
operation(
  "post",
  "/v1/auth/password",
  "changePassword",
  "Verify current password; preserve only current session",
  null,
  204,
  "ChangePasswordInput",
  true
);
operation(
  "post",
  "/v1/accounts",
  "createAccount",
  "Create authentication account",
  ref("Account"),
  201,
  "CreateAccountInput"
);
operation(
  "get",
  "/v1/accounts",
  "listAccounts",
  "List accounts within fixed namespace",
  ref("AccountCollection"),
  200,
  undefined,
  false,
  [
    {
      name: "limit",
      in: "query",
      schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    },
    {
      name: "offset",
      in: "query",
      schema: { type: "integer", minimum: 0, maximum: 1_000_000, default: 0 },
    },
  ]
);
operation(
  "get",
  "/v1/accounts/{accountId}",
  "getAccount",
  "Get an account",
  ref("Account")
);
operation(
  "patch",
  "/v1/accounts/{accountId}",
  "updateAccount",
  "Update identifiers or status",
  ref("Account"),
  200,
  "PatchAccountInput"
);
operation(
  "delete",
  "/v1/accounts/{accountId}",
  "deleteAccount",
  "Soft delete account and revoke sessions",
  null,
  204
);
operation(
  "post",
  "/v1/accounts/@batchGet",
  "batchGetAccounts",
  "Get up to 100 accounts in this namespace",
  array("Account"),
  200,
  "BatchInput"
);
operation(
  "post",
  "/v1/accounts/{accountId}/password",
  "resetPassword",
  "Reset password and revoke all sessions",
  null,
  204,
  "ResetPasswordInput"
);
operation(
  "get",
  "/v1/accounts/{accountId}/sessions",
  "listSessions",
  "List active sessions",
  array("Session")
);
operation(
  "delete",
  "/v1/accounts/{accountId}/sessions",
  "revokeSessions",
  "Revoke one or all sessions",
  null,
  204,
  undefined,
  false,
  [
    {
      name: "sessionId",
      in: "query",
      schema: { type: "string", minLength: 1, maxLength: 128 },
    },
  ]
);
operation(
  "post",
  "/v1/auth/external",
  "externalLogin",
  "Trusted server only: assert a provider-verified identity and create session; never proxy browser input",
  ref("Tokens"),
  200,
  "ExternalLoginInput"
);
const spec = {
  openapi: "3.1.0",
  info: {
    title: "Stargate — internal API",
    version: JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8")
    ).version,
    description:
      "Server-to-server authentication primitives. Registration, CAPTCHA, business authorization and UI belong to the consuming application. All business operations require x-api-key. ns is fixed by the server-side SDK.",
  },
  paths,
  components: {
    securitySchemes: {
      serviceKey: { type: "apiKey", in: "header", name: "x-api-key" },
      accessToken: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
    schemas,
  },
};
await writeFile(
  new URL("../openapi.json", import.meta.url),
  `${JSON.stringify(spec, null, 2)}\n`
);
