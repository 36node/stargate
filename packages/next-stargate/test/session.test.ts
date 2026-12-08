import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  writes: vi.fn(),
  origin: "https://example.test" as string | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(state.origin ? { origin: state.origin } : {}),
  cookies: async () => ({
    get: (name: string) =>
      state.jar.has(name) ? { value: state.jar.get(name) } : undefined,
    set: (name: string, value: string, options: unknown) => {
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
const success = () => Response.json(tokens);
const invalid = () =>
  new Response(JSON.stringify({ error: { code: "REFRESH_INVALID" } }), {
    status: 401,
  });

beforeEach(() => {
  state.jar.clear();
  state.writes.mockClear();
  fetcher.mockReset();
  state.origin = "https://example.test";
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

it("checks live state on every read without writing cookies during RSC rendering", async () => {
  state.jar.set("session", "private-refresh");
  fetcher.mockResolvedValueOnce(success()).mockResolvedValueOnce(invalid());
  const auth = setup();
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(await auth.getSession()).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(state.writes).not.toHaveBeenCalled();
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
  expect(state.writes.mock.calls[0]?.[0]).not.toEqual(
    state.writes.mock.calls[1]?.[0]
  );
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
