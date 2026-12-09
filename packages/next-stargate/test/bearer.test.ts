import { generateKeyPairSync } from "node:crypto";

import { exportJWK, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  writes: vi.fn(),
  authorization: null as string | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      origin: "https://example.test",
      ...(state.authorization ? { authorization: state.authorization } : {}),
    }),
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

import { resetBearerKeys } from "../src/bearer.js";
import { createNextStargate } from "../src/index.js";

const secret = "bearer-jwt-secret-".repeat(2);
const pair = () =>
  generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
const keys = pair();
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
const seconds = () => Math.floor(Date.now() / 1000);
const claims = (extra: Record<string, unknown> = {}) => ({
  sub: "account-1",
  sid: "session-1",
  ns: null,
  iss: "stargate-auth",
  aud: "stargate-auth",
  iat: seconds(),
  exp: seconds() + 600,
  ...extra,
});
const hs256 = (payload = claims(), key = secret) =>
  new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(new TextEncoder().encode(key));
async function es256(
  payload = claims(),
  privateKey = keys.privateKey,
  kid = "key-1"
) {
  const { createPrivateKey } = await import("node:crypto");
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "ES256", typ: "JWT", kid })
    .sign(createPrivateKey(privateKey));
}
async function jwks(publicKey = keys.publicKey, kid = "key-1") {
  const { createPublicKey } = await import("node:crypto");
  const jwk = await exportJWK(createPublicKey(publicKey));
  return { keys: [{ ...jwk, kid, alg: "ES256", use: "sig" }] };
}
const tokens = {
  accountId: "cookie-account",
  sessionId: "cookie-session",
  ns: null,
  accessToken: "private-access",
  accessTokenExpiresAt: "2030-01-01T00:15:00Z",
  refreshKey: "private-refresh",
  refreshExpiresAt: "2030-01-02T00:00:00Z",
};
/** Leaves the cookies of a signed-in browser in the jar. */
async function cookieSession(extra = {}) {
  fetcher.mockResolvedValueOnce(Response.json(tokens));
  await setup(extra).signIn({ login: "user", password: "password" });
  fetcher.mockClear();
  state.writes.mockClear();
}
const bearer = (token: string) => {
  state.authorization = `Bearer ${token}`;
};

beforeEach(() => {
  state.jar.clear();
  state.writes.mockClear();
  state.authorization = null;
  fetcher.mockReset();
  resetBearerKeys();
  vi.useRealTimers();
});

it("ignores Bearer headers unless enabled", async () => {
  bearer(await hs256());
  expect(await setup().getSession()).toBeNull();
  await cookieSession();
  expect(await setup().getSession()).toMatchObject({
    accountId: "cookie-account",
  });
});

it("verifies an HS256 token locally with the shared secret", async () => {
  const payload = claims();
  bearer(await hs256(payload));
  expect(await setup({ bearer: { jwtSecret: secret } }).getSession()).toEqual({
    accountId: "account-1",
    sessionId: "session-1",
    ns: null,
    // The access token's own expiry: a token does not carry the session's.
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(state.writes).not.toHaveBeenCalled();
});

it("accepts any capitalisation of the scheme", async () => {
  state.authorization = `bearer   ${await hs256()}`;
  expect(
    await setup({ bearer: { jwtSecret: secret } }).getSession()
  ).toMatchObject({ accountId: "account-1" });
});

it.each([
  ["expired", () => hs256(claims({ exp: seconds() - 5 }))],
  ["signed with another secret", () => hs256(claims(), "x".repeat(40))],
  ["for another namespace", () => hs256(claims({ ns: "other" }))],
  ["from another issuer", () => hs256(claims({ iss: "other" }))],
  ["for another audience", () => hs256(claims({ aud: "other" }))],
  ["without a session id", () => hs256(claims({ sid: undefined }))],
  ["signed with ES256", () => es256()],
  ["malformed", () => Promise.resolve("not-a-token")],
  ["empty", () => Promise.resolve("")],
])("rejects a token that is %s", async (_name, make) => {
  bearer(await make());
  const auth = setup({ bearer: { jwtSecret: secret } });
  expect(await auth.getSession()).toBeNull();
  await expect(auth.requireSession()).rejects.toThrow("REDIRECT:/login");
});

it("binds a token to the instance namespace", async () => {
  bearer(await hs256(claims({ ns: "driver" })));
  const options = { bearer: { jwtSecret: secret } };
  expect(await setup({ ...options, ns: "driver" }).getSession()).toMatchObject({
    ns: "driver",
  });
  expect(await setup({ ...options, ns: "admin" }).getSession()).toBeNull();
  expect(await setup(options).getSession()).toBeNull();
});

it("judges a Bearer request by its token alone, never by cookies", async () => {
  const options = { bearer: { jwtSecret: secret } };
  await cookieSession(options);
  // No header: the cookie session.
  expect(await setup(options).getSession()).toMatchObject({
    accountId: "cookie-account",
  });
  // A valid token wins over the cookie.
  bearer(await hs256());
  expect(await setup(options).getSession()).toMatchObject({
    accountId: "account-1",
  });
  // An invalid token is not rescued by a valid cookie.
  bearer(await hs256(claims({ exp: seconds() - 5 })));
  expect(await setup(options).getSession()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  expect(state.writes).not.toHaveBeenCalled();
});

it("leaves other Authorization schemes to the cookie path", async () => {
  const options = { bearer: { jwtSecret: secret } };
  await cookieSession(options);
  state.authorization = "Basic dXNlcjpwYXNz";
  expect(await setup(options).getSession()).toMatchObject({
    accountId: "cookie-account",
  });
});

it("verifies an ES256 token with a configured public key", async () => {
  const auth = setup({ bearer: { publicKey: keys.publicKey } });
  bearer(await es256());
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  // Escaped newlines, as in an environment file.
  expect(
    await setup({
      bearer: { publicKey: keys.publicKey.replaceAll("\n", "\\n") },
    }).getSession()
  ).toMatchObject({ accountId: "account-1" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("never accepts a public key as an HMAC secret, or an unsigned token", async () => {
  const auth = setup({ bearer: { publicKey: keys.publicKey } });
  // The classic algorithm confusion attack: the public key is not secret.
  bearer(await hs256(claims(), keys.publicKey));
  expect(await auth.getSession()).toBeNull();
  bearer(await hs256());
  expect(await auth.getSession()).toBeNull();
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  bearer(`${encode({ alg: "none" })}.${encode(claims())}.`);
  expect(await auth.getSession()).toBeNull();
  // A token from another key pair.
  bearer(await es256(claims(), pair().privateKey));
  expect(await auth.getSession()).toBeNull();
});

it("fetches public keys from Stargate once and reuses them", async () => {
  fetcher.mockImplementation(async () => Response.json(await jwks()));
  bearer(await es256());
  // Instances are created per call in applications.
  expect(await setup({ bearer: { jwks: true } }).getSession()).toMatchObject({
    accountId: "account-1",
  });
  expect(await setup({ bearer: { jwks: true } }).getSession()).toMatchObject({
    accountId: "account-1",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0] ?? [];
  expect(String(url)).toBe("https://stargate.internal/v1/auth/jwks");
  expect(init?.headers).toMatchObject({ "x-api-key": "service-secret" });
});

it("picks up a new signing key, at most one fetch per minute", async () => {
  vi.useFakeTimers({ now: Date.now() });
  const next = pair();
  fetcher.mockImplementation(async () => Response.json(await jwks()));
  const auth = setup({ bearer: { jwks: true } });
  bearer(await es256());
  expect(await auth.getSession()).not.toBeNull();
  // Stargate now signs with a key this process has not seen.
  fetcher.mockImplementation(async () =>
    Response.json(await jwks(next.publicKey, "key-2"))
  );
  bearer(await es256(claims(), next.privateKey, "key-2"));
  expect(await auth.getSession()).toBeNull();
  expect(await auth.getSession()).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_001);
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("does not fetch keys for tokens that cannot be ES256", async () => {
  fetcher.mockImplementation(async () => Response.json(await jwks()));
  const auth = setup({ bearer: { jwks: true } });
  bearer(await hs256());
  expect(await auth.getSession()).toBeNull();
  bearer("garbage");
  expect(await auth.getSession()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("reports a key fetch failure instead of signing the caller out", async () => {
  fetcher.mockRejectedValueOnce(new Error("connection refused"));
  const auth = setup({ bearer: { jwks: true } });
  bearer(await es256());
  await expect(auth.getSession()).rejects.toThrow();
  // The failure is not cached.
  fetcher.mockImplementation(async () => Response.json(await jwks()));
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
});

it("keeps keys of different Stargate deployments apart", async () => {
  const other = pair();
  fetcher.mockImplementation(async (url) =>
    Response.json(
      String(url).startsWith("https://other.internal")
        ? await jwks(other.publicKey)
        : await jwks()
    )
  );
  bearer(await es256());
  expect(await setup({ bearer: { jwks: true } }).getSession()).not.toBeNull();
  expect(
    await setup({
      bearer: { jwks: true },
      endpoint: "https://other.internal",
    }).getSession()
  ).toBeNull();
});

it("lets the proxy pass a Bearer request through untouched", async () => {
  const options = { bearer: { jwtSecret: secret } };
  const request = (headers: Record<string, string> = {}) =>
    new NextRequest("https://example.test/api/orders", {
      headers: { cookie: "session=private-refresh", ...headers },
    });
  const passed = await setup(options).proxy(
    request({ authorization: "Bearer anything" })
  );
  expect(fetcher).not.toHaveBeenCalled();
  expect(passed.headers.get("set-cookie")).toBeNull();
  // Without the option the header means nothing and the cookie is refreshed.
  fetcher.mockResolvedValue(Response.json(tokens));
  await setup().proxy(request({ authorization: "Bearer anything" }));
  expect(fetcher).toHaveBeenCalledTimes(1);
  await setup(options).proxy(request());
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("keeps signOut and changePassword on cookies and Origin", async () => {
  const options = { bearer: { jwtSecret: secret } };
  bearer(await hs256());
  // A Bearer token is not a session these mutations can act on.
  await expect(
    setup(options).changePassword({
      currentPassword: "old password",
      newPassword: "new password",
    })
  ).rejects.toThrow("A valid Stargate session is required");
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  [{}, "jwtSecret, publicKey or jwks"],
  [{ publicKey: keys.publicKey, jwks: true }, "either publicKey or jwks"],
  [{ jwtSecret: "short" }, "32 bytes"],
  [{ jwtSecret: "short", jwks: true }, "32 bytes"],
  [{ publicKey: "not a key" }, "PEM"],
  [{ publicKey: keys.privateKey }, "PEM"],
  [{ jwks: false }, "must be true"],
])("rejects bearer configuration %j", (options, message) => {
  expect(() => setup({ bearer: options })).toThrow(message);
});

it.each([
  ["a configured public key", () => ({ publicKey: keys.publicKey })],
  ["fetched public keys", () => ({ jwks: true as const })],
])("accepts both kinds of token while Stargate moves to ES256, with the secret and %s", async (_name, asymmetric) => {
  fetcher.mockImplementation(async () => Response.json(await jwks()));
  const auth = setup({ bearer: { jwtSecret: secret, ...asymmetric() } });
  bearer(await hs256());
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  bearer(await es256());
  expect(await auth.getSession()).toMatchObject({ accountId: "account-1" });
  // Each key still verifies only its own algorithm.
  bearer(await hs256(claims(), keys.publicKey));
  expect(await auth.getSession()).toBeNull();
  bearer(await hs256(claims(), "x".repeat(40)));
  expect(await auth.getSession()).toBeNull();
  bearer(await es256(claims(), pair().privateKey));
  expect(await auth.getSession()).toBeNull();
});

it("rejects a public key of another type", () => {
  const rsa = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  expect(() => setup({ bearer: { publicKey: rsa.publicKey } })).toThrow(
    "P-256"
  );
});
