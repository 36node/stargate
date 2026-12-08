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

import {
  createOAuth,
  type OAuthProvider,
  type OAuthProviders,
} from "./oauth.js";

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

function publicSession(tokens: Tokens): StargateSession {
  return {
    accountId: tokens.accountId,
    sessionId: tokens.sessionId,
    ns: tokens.ns,
    expiresAt: tokens.refreshExpiresAt,
  };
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
  const loginPath = options.loginPath ?? "/login";
  if (
    !loginPath.startsWith("/") ||
    loginPath.startsWith("//") ||
    loginPath.includes("\\") ||
    loginPath.includes("\r") ||
    loginPath.includes("\n")
  ) {
    throw new TypeError("loginPath must be a local application path");
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const client = createStargateClient({
    ...options,
    // A request containing a refresh credential must never enter Next's Data Cache.
    fetch: (input, init) => fetchImpl(input, { ...init, cache: "no-store" }),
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

  async function handleOAuthCallback(
    provider: OAuthProvider,
    request: Request
  ): Promise<StargateSession> {
    const identity = await oauth.complete(provider, request);
    const tokens = await client.externalLogin(identity);
    (await cookies()).set(cookieName, tokens.refreshKey, {
      ...cookieOptions,
      expires: new Date(tokens.refreshExpiresAt),
    });
    return publicSession(tokens);
  }

  async function assertOrigin() {
    if ((await headers()).get("origin") !== origin.origin) {
      throw new StargateOriginError();
    }
  }

  async function readTokens(): Promise<Tokens | null> {
    const refreshKey = (await cookies()).get(cookieName)?.value;
    if (!refreshKey) {
      return null;
    }
    try {
      // Stargate uses a fixed refresh key and expiry. RSC reads need no cookie write
      // and check active account, namespace and live session on every request.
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

  async function getSession(): Promise<StargateSession | null> {
    const tokens = await readTokens();
    return tokens ? publicSession(tokens) : null;
  }

  async function signIn(input: {
    login: string;
    password: string;
  }): Promise<StargateSession> {
    await assertOrigin();
    const tokens = await client.login(input);
    (await cookies()).set(cookieName, tokens.refreshKey, {
      ...cookieOptions,
      expires: new Date(tokens.refreshExpiresAt),
    });
    return publicSession(tokens);
  }

  async function signOut(): Promise<void> {
    await assertOrigin();
    try {
      const tokens = await readTokens();
      if (tokens) {
        await client.logout(tokens.accessToken);
      }
    } finally {
      (await cookies()).set(cookieName, "", { ...cookieOptions, maxAge: 0 });
    }
  }

  async function changePassword(input: {
    currentPassword: string;
    newPassword: string;
  }): Promise<void> {
    await assertOrigin();
    const tokens = await readTokens();
    if (!tokens) {
      throw new StargateSessionRequiredError();
    }
    await client.changePassword(tokens.accessToken, input);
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
  });
}

export type NextStargate = ReturnType<typeof createNextStargate>;
