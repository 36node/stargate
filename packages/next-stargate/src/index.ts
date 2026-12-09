import "server-only";

import { createHash } from "node:crypto";

import {
  createStargateClient,
  StargateApiError,
  type StargateClientOptions,
  type Tokens,
} from "@36node/stargate-sdk";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { type NextRequest, NextResponse } from "next/server";
import { cache } from "react";

import { type BearerOptions, createBearer } from "./bearer.js";
import {
  createOAuth,
  type OAuthProvider,
  type OAuthProviders,
} from "./oauth.js";
import { type AccessState, createSeal } from "./seal.js";

export type { BearerOptions } from "./bearer.js";
export {
  type OAuthProvider,
  type OAuthProviders,
  StargateOAuthError,
} from "./oauth.js";

import type { StargateSession } from "./types.js";

export type { StargateSession } from "./types.js";
export type NextStargateOptions = StargateClientOptions & {
  /** Exact public application origin, e.g. https://shop.example.com. */
  origin: string;
  /** Separate names allow multiple applications on the same host. */
  cookieName?: string;
  /**
   * Secret that encrypts the short-lived session cookie, at least 32 characters.
   * Defaults to a key derived from apiKey; set it to rotate apiKey without
   * signing users out. Instances that share a namespace must share this value.
   */
  cookieSecret?: string;
  /**
   * Also accept `Authorization: Bearer <access token>` on session reads, for
   * clients without cookies such as mini programs. Off unless set. A request
   * with a Bearer header is judged by that token alone and never by cookies.
   */
  bearer?: BearerOptions;
  loginPath?: string;
  providers?: OAuthProviders;
  /** Mount a GET handler at this path followed by /[provider]. */
  oauthCallbackPath?: string;
};

export class StargateOriginError extends Error {
  constructor() {
    super("Session mutations require the configured application Origin");
    this.name = "StargateOriginError";
  }
}

export class StargateSessionRequiredError extends Error {
  constructor() {
    super("A valid Stargate session is required");
    this.name = "StargateSessionRequiredError";
  }
}

function publicSession(tokens: AccessState): StargateSession {
  return {
    accountId: tokens.accountId,
    sessionId: tokens.sessionId,
    ns: tokens.ns,
    expiresAt: tokens.refreshExpiresAt,
  };
}

type CookieWriter = (
  name: string,
  value: string,
  options: Record<string, unknown>
) => void;

/** An access token this close to expiry is not sent on a new service call. */
const ACCESS_TOKEN_MARGIN_MS = 30_000;
let warnedReadOnly = false;

function warnReadOnly() {
  if (warnedReadOnly || process.env.NODE_ENV === "production") {
    return;
  }
  warnedReadOnly = true;
  console.warn(
    "[next-stargate] A session was refreshed where cookies are read-only, so every read contacts Stargate. Export the instance's proxy from proxy.ts to refresh and extend sessions."
  );
}

// One map per Server Component render. Outside a render (Server Actions, Route
// Handlers) React does not memoize, so every call gets a fresh map and a read
// that follows signIn or signOut in the same request is never stale.
const renderReads = cache(
  () => new Map<string, Promise<StargateSession | null>>()
);

const OVERRIDE_HEADERS = "x-middleware-override-headers";
const REQUEST_HEADER_PREFIX = "x-middleware-request-";

/**
 * Makes the request's current Cookie header the one the route receives. Next
 * shows cookies set on a proxy response to page renders only, not to Route
 * Handlers, so the change is forwarded as a request header instead.
 */
function forwardCookies(request: NextRequest, response: NextResponse) {
  const overridden = response.headers.get(OVERRIDE_HEADERS);
  if (overridden === null) {
    const forwarded = NextResponse.next({
      request: { headers: request.headers },
    });
    forwarded.headers.forEach((value, name) => {
      if (name === OVERRIDE_HEADERS || name.startsWith(REQUEST_HEADER_PREFIX)) {
        response.headers.set(name, value);
      }
    });
    return;
  }
  // The caller already overrides request headers: change only the cookies.
  const names = new Set(overridden.split(",").filter(Boolean));
  names.add("cookie");
  response.headers.set(OVERRIDE_HEADERS, [...names].join(","));
  response.headers.set(
    `${REQUEST_HEADER_PREFIX}cookie`,
    request.headers.get("cookie") ?? ""
  );
}

function localPath(path: string) {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    path.includes("\r") ||
    path.includes("\n")
  ) {
    throw new TypeError("loginPath must be a local application path");
  }
  return path;
}

const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;

export function createNextStargate(options: NextStargateOptions) {
  const origin = new URL(options.origin);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new TypeError(
      "origin must be an HTTP(S) origin without a path or credentials"
    );
  }
  const secure = origin.protocol === "https:";
  const scope = createHash("sha256")
    .update(JSON.stringify(options.ns ?? null))
    .digest("hex")
    .slice(0, 16);
  const cookieName =
    options.cookieName ?? `${secure ? "__Host-" : ""}stargate-${scope}`;
  if (
    !COOKIE_NAME.test(cookieName) ||
    (cookieName.startsWith("__Host-") && !secure) ||
    (cookieName.startsWith("__Secure-") && !secure)
  ) {
    throw new TypeError(
      "Invalid cookie name or HTTPS-only prefix on HTTP origin"
    );
  }
  // The refresh cookie keeps its historical name and raw value, so sessions created
  // before the access cookie existed keep working and are upgraded on first use.
  const accessCookieName = `${cookieName}-access`;
  const ns = options.ns ?? null;
  const {
    seal,
    open,
    scope: sealScope,
  } = createSeal({
    secret: options.cookieSecret,
    apiKey: options.apiKey,
    ns,
    cookieName: accessCookieName,
  });
  // Instances are often created per call, so reads are shared by configuration.
  const readScope = `${sealScope}:${String(options.endpoint)}:${cookieName}`;

  const loginPath = localPath(options.loginPath ?? "/login");
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const client = createStargateClient({
    ...options,
    // A request containing a refresh credential must never enter Next's Data Cache.
    fetch: (input, init) => fetchImpl(input, { ...init, cache: "no-store" }),
  });
  const bearer = createBearer({
    options: options.bearer,
    ns,
    scope: readScope,
    loadJwks: () => client.jwks(),
  });
  const cookieOptions = {
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
  };

  const callbackPath = options.oauthCallbackPath ?? "/api/auth/callback";
  const oauth = createOAuth({
    origin: origin.origin,
    apiKey: options.apiKey,
    ns: options.ns,
    cookieName,
    providers: options.providers,
    callbackPath,
    fetch: fetchImpl,
    timeoutMs: options.timeoutMs ?? 10_000,
  });

  async function signInWithProvider(provider: OAuthProvider): Promise<never> {
    await assertOrigin();
    redirect(await oauth.start(provider));
  }

  function writeSession(set: CookieWriter, tokens: Tokens) {
    set(cookieName, tokens.refreshKey, {
      ...cookieOptions,
      expires: new Date(tokens.refreshExpiresAt),
    });
    // Expiring with the access token makes its absence the signal to refresh.
    set(accessCookieName, seal(tokens), {
      ...cookieOptions,
      expires: new Date(tokens.accessTokenExpiresAt),
    });
  }

  function clearSession(set: CookieWriter) {
    set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    set(accessCookieName, "", { ...cookieOptions, maxAge: 0 });
  }

  /** Server Components cannot write cookies; there the proxy owns the update. */
  async function writeIfAllowed(write: (set: CookieWriter) => void) {
    const jar = await cookies();
    try {
      write((name, value, cookie) => jar.set(name, value, cookie));
    } catch {
      warnReadOnly();
    }
  }

  async function handleOAuthCallback(
    provider: OAuthProvider,
    request: Request
  ): Promise<StargateSession> {
    const identity = await oauth.complete(provider, request);
    const tokens = await client.externalLogin(identity);
    const jar = await cookies();
    writeSession((name, value, cookie) => jar.set(name, value, cookie), tokens);
    return publicSession(tokens);
  }

  async function assertOrigin() {
    if ((await headers()).get("origin") !== origin.origin) {
      throw new StargateOriginError();
    }
  }

  /** Null means Stargate rejected the key. Any other failure is thrown. */
  async function refresh(refreshKey: string): Promise<Tokens | null> {
    try {
      // The refresh key is fixed; a refresh slides the session expiry and checks
      // the account, namespace and live session.
      return await client.refresh({ refreshKey });
    } catch (error) {
      if (
        error instanceof StargateApiError &&
        error.code === "REFRESH_INVALID"
      ) {
        return null;
      }
      // Configuration and service failures must not masquerade as a signed-out user.
      throw error;
    }
  }

  /**
   * Trusts the encrypted access cookie until the access token expires, so most
   * reads never contact Stargate. Revocation is therefore observed within one
   * access-token lifetime rather than immediately.
   */
  async function readTokens(marginMs = 0): Promise<AccessState | null> {
    const jar = await cookies();
    const local = open(jar.get(accessCookieName)?.value, marginMs);
    if (local) {
      return local;
    }
    const refreshKey = jar.get(cookieName)?.value;
    if (!refreshKey) {
      return null;
    }
    const tokens = await refresh(refreshKey);
    await writeIfAllowed((set) =>
      tokens ? writeSession(set, tokens) : clearSession(set)
    );
    return tokens;
  }

  /** A Bearer header decides alone; cookies are read only without one. */
  async function readSession(): Promise<StargateSession | null> {
    const viaBearer = await bearer.read((await headers()).get("authorization"));
    if (viaBearer !== undefined) {
      return viaBearer;
    }
    const tokens = await readTokens();
    return tokens ? publicSession(tokens) : null;
  }

  /** Layouts, pages and components of one render share a single read. */
  function getSession(): Promise<StargateSession | null> {
    const reads = renderReads();
    let read = reads.get(readScope);
    if (!read) {
      read = readSession();
      reads.set(readScope, read);
    }
    return read;
  }

  /**
   * Refreshes an expired access cookie and extends the session cookie. Call it
   * from proxy.ts on every matched request; pass the response of a previous
   * call to combine several instances or your own proxy logic. Return the
   * response it gives back: a redirect or rewrite built separately would drop
   * the refreshed cookies.
   */
  async function updateSession(
    request: NextRequest,
    response: NextResponse = NextResponse.next()
  ): Promise<NextResponse> {
    // A Bearer request carries its own credentials and never touches cookies.
    if (
      bearer.token(request.headers.get("authorization")) !== undefined ||
      open(request.cookies.get(accessCookieName)?.value)
    ) {
      return response;
    }
    const refreshKey = request.cookies.get(cookieName)?.value;
    if (!refreshKey) {
      return response;
    }
    let tokens: Tokens | null;
    try {
      tokens = await refresh(refreshKey);
    } catch {
      // Keep the cookies: an outage must not sign users out, and must not take
      // down routes that need no session. A session read reports the failure.
      return response;
    }
    // The browser gets Set-Cookie; the handler of this very request gets the
    // same change on its Cookie header, so it does not refresh a second time.
    const set: CookieWriter = (name, value, cookie) => {
      response.cookies.set(name, value, cookie);
      if (value) {
        request.cookies.set(name, value);
      } else {
        request.cookies.delete(name);
      }
    };
    if (tokens) {
      writeSession(set, tokens);
    } else {
      clearSession(set);
    }
    forwardCookies(request, response);
    return response;
  }

  function proxy(request: NextRequest): Promise<NextResponse> {
    return updateSession(request);
  }

  async function signIn(input: {
    login: string;
    password: string;
  }): Promise<StargateSession> {
    await assertOrigin();
    const tokens = await client.login(input);
    const jar = await cookies();
    writeSession((name, value, cookie) => jar.set(name, value, cookie), tokens);
    return publicSession(tokens);
  }

  async function signOut(): Promise<void> {
    await assertOrigin();
    try {
      const tokens = await readTokens(ACCESS_TOKEN_MARGIN_MS);
      if (tokens) {
        await client.logout(tokens.accessToken);
      }
    } finally {
      const jar = await cookies();
      clearSession((name, value, cookie) => jar.set(name, value, cookie));
    }
  }

  async function changePassword(input: {
    currentPassword: string;
    newPassword: string;
  }): Promise<void> {
    await assertOrigin();
    const tokens = await readTokens(ACCESS_TOKEN_MARGIN_MS);
    if (!tokens) {
      throw new StargateSessionRequiredError();
    }
    try {
      await client.changePassword(tokens.accessToken, input);
    } catch (error) {
      // A locally trusted token may belong to a session revoked since it was issued.
      if (
        error instanceof StargateApiError &&
        error.code === "ACCESS_TOKEN_INVALID"
      ) {
        throw new StargateSessionRequiredError();
      }
      throw error;
    }
  }

  async function requireSession(): Promise<StargateSession> {
    const session = await getSession();
    if (!session) {
      redirect(loginPath);
    }
    return session;
  }

  return Object.freeze({
    getSession,
    requireSession,
    signIn,
    signInWithProvider,
    handleOAuthCallback,
    signOut,
    changePassword,
    updateSession,
    proxy,
  });
}

export type NextStargate = ReturnType<typeof createNextStargate>;
