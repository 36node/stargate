/** Server-side SDK. Never expose apiKey to a browser or mobile application. */
export type StargateClientOptions = {
  endpoint: string;
  apiKey: string;
  ns?: string | null;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

import type { components } from "./openapi.js";
export type Account = components["schemas"]["Account"];
export type CreateAccountInput = components["schemas"]["CreateAccountInput"];
export type PatchAccountInput = components["schemas"]["PatchAccountInput"];
export type Tokens = components["schemas"]["Tokens"];
export type Session = components["schemas"]["Session"];
export type Jwks = components["schemas"]["Jwks"];
export type AccountCollection = components["schemas"]["AccountCollection"];
export class StargateApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId?: string;
  constructor(
    code: string,
    status: number,
    message: string,
    requestId?: string
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.name = "StargateApiError";
  }
}
/** Transport errors never retry mutations automatically: retry account creation with the same idempotencyKey. */
export class StargateTransportError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StargateTransportError";
  }
}
const NS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const TRAILING_SLASH = /\/$/;
export function createStargateClient(options: StargateClientOptions) {
  const endpoint = new URL(options.endpoint);
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new TypeError(
      "endpoint must be an HTTP(S) URL without credentials, query or fragment"
    );
  }
  if (typeof options.apiKey !== "string" || !options.apiKey.trim()) {
    throw new TypeError("apiKey is required");
  }
  const ns = options.ns ?? null;
  if (ns !== null && (typeof ns !== "string" || !NS_PATTERN.test(ns))) {
    throw new TypeError("ns must be null or a non-empty namespace");
  }
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new TypeError("timeoutMs must be positive");
  }
  const apiKey = options.apiKey;
  const base = endpoint.toString().replace(TRAILING_SLASH, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one centralized transport path owns headers, timeout and error decoding
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    token?: string
  ): Promise<T> {
    const headers: Record<string, string> = { "x-api-key": apiKey };
    if (ns !== null) {
      headers["x-auth-ns"] = ns;
    }
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (token !== undefined) {
      headers.authorization = `Bearer ${token}`;
    }
    let response: Response;
    let value: unknown;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
      value = response.status === 204 ? undefined : await response.json();
    } catch (cause) {
      throw new StargateTransportError("Stargate request failed", { cause });
    }
    if (!response.ok) {
      const data = value as {
        error?: { code?: string; message?: string };
        requestId?: string;
      } | null;
      throw new StargateApiError(
        data?.error?.code ?? "HTTP_ERROR",
        response.status,
        data?.error?.message ?? "Stargate request failed",
        data?.requestId ?? response.headers.get("x-request-id") ?? undefined
      );
    }
    return value as T;
  }
  const accountPath = (id: string) => `/v1/accounts/${encodeURIComponent(id)}`;
  return Object.freeze({
    ns,
    accounts: Object.freeze({
      create: (input: CreateAccountInput) =>
        request<Account>("POST", "/v1/accounts", input),
      get: (id: string) => request<Account>("GET", accountPath(id)),
      list: (page: { limit?: number; offset?: number } = {}) => {
        const query = new URLSearchParams();
        if (page.limit !== undefined) {
          query.set("limit", String(page.limit));
        }
        if (page.offset !== undefined) {
          query.set("offset", String(page.offset));
        }
        return request<AccountCollection>("GET", `/v1/accounts?${query}`);
      },
      batchGet: (accountIds: string[]) =>
        request<Account[]>("POST", "/v1/accounts/@batchGet", { accountIds }),
      update: (id: string, input: PatchAccountInput) =>
        request<Account>("PATCH", accountPath(id), input),
      delete: (id: string) => request<void>("DELETE", accountPath(id)),
      resetPassword: (id: string, password: string) =>
        request<void>("POST", `${accountPath(id)}/password`, { password }),
    }),
    login: (input: { login: string; password: string }) =>
      request<Tokens>("POST", "/v1/auth/login", input),
    /** Trusted server only. Verify the provider authorization code before calling. */
    externalLogin: (input: components["schemas"]["ExternalLoginInput"]) =>
      request<Tokens>("POST", "/v1/auth/external", input),
    refresh: (input: { refreshKey: string }) =>
      request<Tokens>("POST", "/v1/auth/refresh", input),
    /** Public keys for verifying access tokens locally (ES256 deployments). */
    jwks: () => request<Jwks>("GET", "/v1/auth/jwks"),
    logout: (accessToken: string) =>
      request<void>("POST", "/v1/auth/logout", undefined, accessToken),
    changePassword: (
      accessToken: string,
      input: { currentPassword: string; newPassword: string }
    ) => request<void>("POST", "/v1/auth/password", input, accessToken),
    sessions: Object.freeze({
      list: (accountId: string) =>
        request<Session[]>("GET", `${accountPath(accountId)}/sessions`),
      revoke: (accountId: string, sessionId?: string) =>
        request<void>(
          "DELETE",
          `${accountPath(accountId)}/sessions${sessionId === undefined ? "" : `?sessionId=${encodeURIComponent(sessionId)}`}`
        ),
    }),
  });
}
export type StargateClient = ReturnType<typeof createStargateClient>;
