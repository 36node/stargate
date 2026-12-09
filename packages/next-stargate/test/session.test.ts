import { NextRequest, NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  writes: vi.fn(),
  origin: "https://example.test" as string | null,
  // Server Components may read cookies but not write them.
  readOnly: false,
  // Stands in for React's per-render memoization, which is inactive outside a render.
  render: null as { value?: unknown } | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache:
    <T>(fn: () => T) =>
    () => {
      if (!state.render) {
        return fn();
      }
      if (!("value" in state.render)) {
        state.render.value = fn();
      }
      return state.render.value as T;
    },
}));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(state.origin ? { origin: state.origin } : {}),
  cookies: async () => ({
    get: (name: string) =>
      state.jar.has(name) ? { value: state.jar.get(name) } : undefined,
    set: (name: string, value: string, options: unknown) => {
      if (state.readOnly) {
        throw new Error("Cookies can only be modified in a Server Action");
      }
      state.writes(name, value, options);
      state.jar.set(name, value);
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
}));

import {
  createNextStargate,
  StargateOriginError,
  StargateSessionRequiredError,
} from "../src/index.js";

const tokens = {
  accountId: "account-1",
  sessionId: "session-1",
  ns: null,
  accessToken: "private-access",
  accessTokenExpiresAt: "2030-01-01T00:15:00Z",
  refreshKey: "private-refresh",
  refreshExpiresAt: "2030-01-02T00:00:00Z",
};
const SEALED = /^v1\.[\w-]+$/;
const fetcher = vi.fn<typeof fetch>();
const setup = (extra = {}) =>
  createNextStargate({
    endpoint: "https://stargate.internal",
    apiKey: "service-secret",
    origin: "https://example.test",
    cookieName: "session",
    fetch: fetcher,
    ...extra,
  });
const success = (extra = {}) => Response.json({ ...tokens, ...extra });
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
/** Signs in and returns the cookies a browser would hold afterwards. */
async function signedIn(extra = {}, response = {}) {
  fetcher.mockResolvedValueOnce(success(response));
  const auth = setup(extra);
  await auth.signIn({ login: "me", password: "secret" });
  fetcher.mockReset();
  state.writes.mockClear();
  return auth;
}
const browser = (cookies: Record<string, string>) =>
  new NextRequest("https://example.test/dashboard", {
    headers: {
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
  });
const invalid = () =>
  new Response(JSON.stringify({ error: { code: "REFRESH_INVALID" } }), {
    status: 401,
  });

beforeEach(() => {
  state.jar.clear();
  state.writes.mockClear();
  fetcher.mockReset();
  state.origin = "https://example.test";
  state.readOnly = false;
  state.render = null;
  vi.restoreAllMocks();
});

it("sets a secure HttpOnly session cookie and returns only public identity", async () => {
  fetcher.mockResolvedValue(success());
  const session = await setup().signIn({ login: "me", password: "secret" });
  expect(session).toEqual({
    accountId: "account-1",
    sessionId: "session-1",
    ns: null,
    expiresAt: tokens.refreshExpiresAt,
  });
  expect(state.writes).toHaveBeenCalledWith("session", "private-refresh", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    expires: new Date(tokens.refreshExpiresAt),
  });
  expect(state.writes).toHaveBeenCalledWith(
    "session-access",
    expect.stringMatching(SEALED),
    {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      expires: new Date(tokens.accessTokenExpiresAt),
    }
  );
  // The access cookie is encrypted: no token, key or identity is readable in it.
  const sealed = state.jar.get("session-access")!;
  for (const secret of ["private-access", "private-refresh", "account-1"]) {
    expect(sealed).not.toContain(secret);
    expect(Buffer.from(sealed.slice(3), "base64url").toString()).not.toContain(
      secret
    );
  }
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    cache: "no-store",
    headers: { "x-api-key": "service-secret" },
  });
});

it.each([
  null,
  "https://evil.test",
  "null",
])("rejects mutation origin %s before authentication", async (origin) => {
  state.origin = origin;
  const auth = setup();
  await expect(
    auth.signIn({ login: "me", password: "secret" })
  ).rejects.toBeInstanceOf(StargateOriginError);
  await expect(auth.signOut()).rejects.toBeInstanceOf(StargateOriginError);
  await expect(
    auth.changePassword({ currentPassword: "a", newPassword: "b" })
  ).rejects.toBeInstanceOf(StargateOriginError);
  expect(fetcher).not.toHaveBeenCalled();
  expect(state.writes).not.toHaveBeenCalled();
});

it("reads an anonymous session without accessing the service", async () => {
  expect(await setup().getSession()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("verifies a live access cookie locally without contacting the service", async () => {
  const auth = await signedIn();
  state.readOnly = true;
  expect(await auth.getSession()).toEqual({
    accountId: "account-1",
    sessionId: "session-1",
    ns: null,
    expiresAt: tokens.refreshExpiresAt,
  });
  expect(await auth.requireSession()).toMatchObject({ sessionId: "session-1" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("refreshes once the access token expires and extends both cookies", async () => {
  const auth = await signedIn({}, { accessTokenExpiresAt: soon(1000) });
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
  const extended = "2030-01-09T00:00:00Z";
  fetcher.mockResolvedValueOnce(success({ refreshExpiresAt: extended }));
  expect(await auth.getSession()).toMatchObject({ expiresAt: extended });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "https://stargate.internal/v1/auth/refresh"
  );
  expect(state.writes).toHaveBeenCalledWith(
    "session",
    "private-refresh",
    expect.objectContaining({ expires: new Date(extended) })
  );
  expect(state.writes).toHaveBeenCalledWith(
    "session-access",
    expect.any(String),
    expect.objectContaining({ expires: new Date(tokens.accessTokenExpiresAt) })
  );
  // The rewritten access cookie serves the next read locally.
  expect(await auth.getSession()).toMatchObject({ expiresAt: extended });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("upgrades a session cookie issued before the access cookie existed", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockResolvedValueOnce(success());
  const auth = setup();
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(state.jar.has("session-access")).toBe(true);
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("still reads a session where cookies are read-only, and warns once in development", async () => {
  state.jar.set("session", "private-refresh");
  state.readOnly = true;
  fetcher.mockImplementation(async () => success());
  const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
  const auth = setup();
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(state.writes).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]?.[0]).toContain("proxy.ts");
});

it("clears both cookies when the service rejects the refresh key", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockResolvedValueOnce(invalid());
  expect(await setup().getSession()).toBeNull();
  expect(state.jar.get("session")).toBe("");
  expect(state.jar.get("session-access")).toBe("");
});

it("shares one read across a Server Component render, even between instances", async () => {
  state.jar.set("session", "private-refresh");
  state.readOnly = true;
  vi.spyOn(console, "warn").mockReturnValue(undefined);
  fetcher.mockImplementation(async () => success());
  state.render = {};
  const [a, b] = await Promise.all([
    setup().getSession(),
    setup().getSession(),
  ]);
  expect(a).toMatchObject({ accountId: "account-1" });
  expect(b).toBe(a);
  expect(fetcher).toHaveBeenCalledTimes(1);
  // A differently configured instance in the same render is a separate read.
  await setup({ ns: "admin" }).getSession();
  expect(fetcher).toHaveBeenCalledTimes(2);
  // A new render reads again.
  state.render = {};
  await setup().getSession();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([
  [
    "a tampered value",
    (v: string) => `${v.slice(0, -2)}${v.endsWith("AA") ? "BB" : "AA"}`,
  ],
  ["a truncated value", (v: string) => v.slice(0, 20)],
  ["an unknown version", (v: string) => v.replace("v1.", "v2.")],
  [
    "a forged plaintext session",
    () =>
      `v1.${Buffer.from(JSON.stringify({ ...tokens, accountId: "victim" })).toString("base64url")}`,
  ],
])("does not trust %s in the access cookie", async (_name, forge) => {
  const auth = await signedIn();
  state.jar.set("session-access", forge(state.jar.get("session-access")!));
  state.jar.delete("session");
  expect(await auth.getSession()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  ["another namespace", { ns: "admin" }],
  ["another cookie secret", { cookieSecret: "c".repeat(32) }],
  ["another API key", { apiKey: "other-service-secret" }],
])("does not trust an access cookie sealed for %s", async (_name, other) => {
  await signedIn();
  state.jar.delete("session");
  expect(await setup(other).getSession()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps sessions across an API key rotation when cookieSecret is set", async () => {
  const cookieSecret = "s".repeat(32);
  await signedIn({ cookieSecret });
  expect(
    await setup({ cookieSecret, apiKey: "rotated-service-secret" }).getSession()
  ).toMatchObject({ accountId: "account-1" });
  expect(fetcher).not.toHaveBeenCalled();
  expect(() => setup({ cookieSecret: "short" })).toThrow(TypeError);
});

it("proxy passes a request with a live access cookie through untouched", async () => {
  const auth = await signedIn();
  const response = await auth.proxy(browser(Object.fromEntries(state.jar)));
  expect(fetcher).not.toHaveBeenCalled();
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("x-middleware-next")).toBe("1");
});

it("proxy ignores requests without a session", async () => {
  const response = await setup().proxy(browser({ other: "1" }));
  expect(fetcher).not.toHaveBeenCalled();
  expect(response.headers.get("set-cookie")).toBeNull();
});

it("proxy refreshes an expired access cookie and extends the session cookie", async () => {
  const extended = "2030-01-09T00:00:00Z";
  fetcher.mockResolvedValueOnce(success({ refreshExpiresAt: extended }));
  const auth = setup();
  const response = await auth.proxy(browser({ session: "private-refresh" }));
  expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
    refreshKey: "private-refresh",
  });
  expect(response.cookies.get("session")).toMatchObject({
    value: "private-refresh",
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    expires: new Date(extended),
  });
  expect(response.cookies.get("session-access")).toMatchObject({
    httpOnly: true,
    secure: true,
    expires: new Date(tokens.accessTokenExpiresAt),
  });
  // The route of this very request receives the refreshed cookies on its
  // Cookie header, alongside every other request header.
  expect(response.headers.get("x-middleware-override-headers")).toBe("cookie");
  expect(response.headers.get("x-middleware-request-cookie")).toBe(
    `session=private-refresh; session-access=${response.cookies.get("session-access")!.value}`
  );
  state.jar.set("session", "private-refresh");
  state.jar.set(
    "session-access",
    response.cookies.get("session-access")!.value
  );
  state.readOnly = true;
  expect(await auth.getSession()).toMatchObject({ expiresAt: extended });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("proxy clears both cookies when the session is no longer valid", async () => {
  fetcher.mockResolvedValueOnce(invalid());
  const response = await setup().proxy(browser({ session: "revoked" }));
  for (const name of ["session", "session-access"]) {
    expect(response.cookies.get(name)).toMatchObject({ value: "", maxAge: 0 });
  }
  expect(response.headers.get("x-middleware-request-cookie")).toBe("");
});

it("updateSession keeps request headers the caller already overrides", async () => {
  fetcher.mockResolvedValueOnce(success());
  const request = browser({ session: "private-refresh", theme: "dark" });
  const headers = new Headers(request.headers);
  headers.set("x-tenant", "acme");
  const response = await setup().updateSession(
    request,
    NextResponse.next({ request: { headers } })
  );
  expect(response.headers.get("x-middleware-request-x-tenant")).toBe("acme");
  expect(
    response.headers.get("x-middleware-override-headers")?.split(",").sort()
  ).toEqual(["cookie", "x-tenant"]);
  expect(response.headers.get("x-middleware-request-cookie")).toContain(
    "theme=dark; session-access=v1."
  );
});

it("proxy keeps the cookies and the request alive during a service outage", async () => {
  fetcher.mockRejectedValue(new Error("offline"));
  const auth = setup();
  const response = await auth.proxy(browser({ session: "private-refresh" }));
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("x-middleware-next")).toBe("1");
  // The failure surfaces where a session is actually required.
  state.jar.set("session", "private-refresh");
  await expect(auth.getSession()).rejects.toMatchObject({
    name: "StargateTransportError",
  });
});

it("updateSession composes several namespaces on one response", async () => {
  fetcher.mockImplementation(async (_url, init) =>
    success({ ns: new Headers(init?.headers).get("x-auth-ns") })
  );
  const admin = setup({ ns: "admin", cookieName: "admin" });
  const driver = setup({ ns: "driver", cookieName: "driver" });
  const request = browser({ admin: "admin-refresh", driver: "driver-refresh" });
  const base = NextResponse.next();
  base.headers.set("x-app", "1");
  const response = await driver.updateSession(
    request,
    await admin.updateSession(request, base)
  );
  expect(response).toBe(base);
  expect(response.headers.get("x-app")).toBe("1");
  expect(
    response.cookies
      .getAll()
      .map((cookie) => cookie.name)
      .sort()
  ).toEqual(["admin", "admin-access", "driver", "driver-access"]);
  const forwarded = response.headers.get("x-middleware-request-cookie")!;
  for (const name of ["admin-access=v1.", "driver-access=v1."]) {
    expect(forwarded).toContain(name);
  }
  // Each access cookie is accepted only by the instance of its own namespace.
  state.jar.set("admin-access", response.cookies.get("driver-access")!.value);
  state.jar.set("driver-access", response.cookies.get("driver-access")!.value);
  fetcher.mockClear();
  expect(await admin.getSession()).toBeNull();
  expect(await driver.getSession()).toMatchObject({ ns: "driver" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not hide service failures as anonymous sessions", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockRejectedValue(new Error("offline"));
  await expect(setup().getSession()).rejects.toMatchObject({
    name: "StargateTransportError",
  });
});

it("does not hide bad service credentials as an invalid user session", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockResolvedValue(
    new Response(JSON.stringify({ error: { code: "API_KEY_INVALID" } }), {
      status: 401,
    })
  );
  await expect(setup().getSession()).rejects.toMatchObject({
    code: "API_KEY_INVALID",
  });
});

it("signs out with the local access token and clears both cookies", async () => {
  const auth = await signedIn();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await auth.signOut();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "https://stargate.internal/v1/auth/logout"
  );
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    headers: { authorization: "Bearer private-access" },
  });
  expect(state.jar.get("session")).toBe("");
  expect(state.jar.get("session-access")).toBe("");
});

it("does not send an access token that is about to expire", async () => {
  const auth = await signedIn({}, { accessTokenExpiresAt: soon(10_000) });
  fetcher
    .mockResolvedValueOnce(success({ accessToken: "fresh-access" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await auth.signOut();
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    headers: { authorization: "Bearer fresh-access" },
  });
});

it("reports a session revoked since the access token was issued when changing passwords", async () => {
  const auth = await signedIn();
  fetcher.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: { code: "ACCESS_TOKEN_INVALID" } }), {
      status: 401,
    })
  );
  await expect(
    auth.changePassword({ currentPassword: "a", newPassword: "b" })
  ).rejects.toBeInstanceOf(StargateSessionRequiredError);
});

it("revokes the live session and clears the cookie", async () => {
  state.jar.set("session", "private-refresh");
  fetcher
    .mockResolvedValueOnce(success())
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await setup().signOut();
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    headers: { authorization: "Bearer private-access" },
  });
  expect(state.writes).toHaveBeenCalledWith(
    "session",
    "",
    expect.objectContaining({ maxAge: 0, httpOnly: true, secure: true })
  );
});

it("clears the local cookie even when remote sign-out fails, and reports the failure", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockRejectedValue(new Error("offline"));
  await expect(setup().signOut()).rejects.toThrow();
  expect(state.jar.get("session")).toBe("");
});

it("signing out with an invalid cookie is idempotent", async () => {
  state.jar.set("session", "invalid");
  fetcher.mockResolvedValue(invalid());
  await setup().signOut();
  expect(state.jar.get("session")).toBe("");
});

it("preserves the current cookie when credentials are rejected", async () => {
  state.jar.set("session", "previous");
  fetcher.mockResolvedValue(
    new Response(JSON.stringify({ error: { code: "LOGIN_INVALID" } }), {
      status: 401,
    })
  );
  await expect(
    setup().signIn({ login: "me", password: "wrong" })
  ).rejects.toMatchObject({ code: "LOGIN_INVALID" });
  expect(state.jar.get("session")).toBe("previous");
  expect(state.writes).not.toHaveBeenCalled();
});

it("requires a session before changing passwords", async () => {
  await expect(
    setup().changePassword({ currentPassword: "a", newPassword: "b" })
  ).rejects.toBeInstanceOf(StargateSessionRequiredError);
});

it("redirects unauthenticated page requests to the configured local path", async () => {
  await expect(
    setup({ loginPath: "/sign-in" }).requireSession()
  ).rejects.toThrow("REDIRECT:/sign-in");
});

it.each([
  "//evil.test",
  "https://evil.test",
  "/\\evil.test",
  "/login\n",
])("rejects unsafe login path %s", (loginPath) => {
  expect(() => setup({ loginPath })).toThrow(TypeError);
});

it.each([
  "ftp://example.test",
  "https://user:pass@example.test",
  "https://example.test/path",
])("rejects invalid application origin %s", (origin) => {
  expect(() => setup({ origin })).toThrow(TypeError);
});

it("isolates the default cookie name by namespace", async () => {
  fetcher.mockImplementation(async () => success());
  await setup({ cookieName: undefined }).signIn({
    login: "me",
    password: "secret",
  });
  await setup({ cookieName: undefined, ns: "admin" }).signIn({
    login: "me",
    password: "secret",
  });
  const names = state.writes.mock.calls.map((call) => call[0]);
  expect(names).toHaveLength(4);
  expect(new Set(names).size).toBe(4);
  expect(names[1]).toBe(`${names[0]}-access`);
  expect(state.writes.mock.calls[0]?.[0]).toEqual(
    expect.stringContaining("__Host-stargate-")
  );
});

it("rejects cookie attributes injected through the name and secure prefixes on HTTP", () => {
  expect(() => setup({ cookieName: "session; Path=/" })).toThrow(TypeError);
  expect(() =>
    setup({ origin: "http://localhost", cookieName: "__Host-session" })
  ).toThrow(TypeError);
});

const providers = {
  github: { clientId: "github-app", clientSecret: "github-secret" },
  google: { clientId: "google-app", clientSecret: "google-secret" },
  wechat: { clientId: "wechat-app", clientSecret: "wechat-secret" },
};
type Provider = keyof typeof providers;
async function begin(provider: Provider, extra = {}) {
  const auth = setup({ providers, ...extra });
  let location = "";
  try {
    await auth.signInWithProvider(provider);
  } catch (error) {
    location = (error as Error).message.replace("REDIRECT:", "");
  }
  const url = new URL(location);
  const callback = new URL(url.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "one-time-code");
  callback.searchParams.set("state", url.searchParams.get("state")!);
  return { auth, url, request: new Request(callback), callback };
}

it.each([
  "github",
  "google",
  "wechat",
] as const)("completes %s login without exposing provider credentials", async (provider) => {
  const { auth, url, request } = await begin(provider);
  expect(
    url.searchParams.get(provider === "wechat" ? "appid" : "client_id")
  ).toBe(providers[provider].clientId);
  expect(url.toString()).not.toContain("secret");
  expect(state.writes).toHaveBeenCalledWith(
    `session-oauth-${provider}`,
    expect.any(String),
    expect.objectContaining({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: 600,
    })
  );
  if (provider !== "wechat") {
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    fetcher.mockResolvedValueOnce(
      Response.json({ access_token: "provider-token" })
    );
    fetcher.mockResolvedValueOnce(
      Response.json(
        provider === "github"
          ? { id: 123, login: "mutable" }
          : { sub: "stable-subject" }
      )
    );
  } else {
    expect(url.searchParams.get("scope")).toBe("snsapi_login");
    fetcher.mockResolvedValueOnce(
      Response.json({
        access_token: "provider-token",
        openid: "stable-openid",
        unionid: "ignored-unionid",
      })
    );
  }
  fetcher.mockResolvedValueOnce(success());
  state.origin = null; // OAuth top-level GET redirects have no Origin header.
  expect(await auth.handleOAuthCallback(provider, request)).toMatchObject({
    accountId: tokens.accountId,
  });
  expect(state.jar.get("session")).toBe(tokens.refreshKey);
  expect(state.jar.get(`session-oauth-${provider}`)).toBe("");
  const calls = fetcher.mock.calls;
  expect(calls.at(-1)?.[0]).toBe("https://stargate.internal/v1/auth/external");
  expect(JSON.parse(String(calls.at(-1)?.[1]?.body))).toEqual({
    provider,
    clientId: providers[provider].clientId,
    subject: {
      github: "123",
      google: "stable-subject",
      wechat: "stable-openid",
    }[provider],
  });
  for (const [, init] of calls.slice(0, -1)) {
    expect(init?.cache).toBe("no-store");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).has("x-api-key")).toBe(false);
  }
  if (provider !== "wechat") {
    const { createHash } = await import("node:crypto");
    const body = new URLSearchParams(String(calls[0]?.[1]?.body));
    expect(
      createHash("sha256")
        .update(body.get("code_verifier")!)
        .digest("base64url")
    ).toBe(url.searchParams.get("code_challenge"));
  }
  const count = calls.length;
  await expect(
    auth.handleOAuthCallback(provider, request)
  ).rejects.toMatchObject({ name: "StargateOAuthError" });
  expect(fetcher).toHaveBeenCalledTimes(count);
});

it.each([
  "missing",
  "state",
  "signature",
  "expired",
  "denied",
  "duplicate",
  "path",
  "namespace",
  "client",
])("rejects %s OAuth callbacks before contacting providers", async (kind) => {
  const { auth, request, callback } = await begin("github");
  let handler = auth;
  if (kind === "missing") {
    state.jar.clear();
  }
  if (kind === "state") {
    callback.searchParams.set("state", "forged");
  }
  if (kind === "signature") {
    state.jar.set(
      "session-oauth-github",
      `${state.jar.get("session-oauth-github")}x`
    );
  }
  if (kind === "denied") {
    callback.searchParams.set("error", "access_denied");
  }
  if (kind === "duplicate") {
    callback.searchParams.append("code", "second");
  }
  if (kind === "path") {
    callback.pathname = "/api/auth/callback/google";
  }
  if (kind === "namespace") {
    handler = setup({ providers, ns: "another" });
  }
  if (kind === "client") {
    handler = setup({
      providers: { github: { ...providers.github, clientId: "other-app" } },
    });
  }
  if (kind === "expired") {
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601_000);
  }
  try {
    await expect(
      handler.handleOAuthCallback(
        "github",
        kind === "missing" ? request : new Request(callback)
      )
    ).rejects.toMatchObject({ name: "StargateOAuthError" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(state.jar.get("session")).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
  }
});

it("requires same-origin POST initiation and configured providers", async () => {
  state.origin = "https://evil.test";
  await expect(
    setup({ providers }).signInWithProvider("github")
  ).rejects.toBeInstanceOf(StargateOriginError);
  state.origin = "https://example.test";
  await expect(setup().signInWithProvider("github")).rejects.toMatchObject({
    name: "StargateOAuthError",
  });
  expect(state.writes).not.toHaveBeenCalled();
});

it.each([
  { error: "bad_verification_code", access_token: "bad" },
  { access_token: "" },
  { errcode: 40_029, errmsg: "invalid code" },
])("does not issue sessions when token exchange fails: %j", async (response) => {
  const { auth, request } = await begin("wechat");
  fetcher.mockResolvedValueOnce(Response.json(response));
  await expect(
    auth.handleOAuthCallback("wechat", request)
  ).rejects.toMatchObject({ name: "StargateOAuthError" });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(state.jar.get("session")).toBeUndefined();
});

it("does not accept an email in place of a stable Google subject", async () => {
  const { auth, request } = await begin("google");
  fetcher
    .mockResolvedValueOnce(Response.json({ access_token: "token" }))
    .mockResolvedValueOnce(Response.json({ email: "someone@example.test" }));
  await expect(
    auth.handleOAuthCallback("google", request)
  ).rejects.toMatchObject({ name: "StargateOAuthError" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
