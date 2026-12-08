import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { cookies } from "next/headers";

export type OAuthProvider = "github" | "google" | "wechat";
export type OAuthProviders = Partial<
  Record<
    OAuthProvider,
    {
      clientId: string;
      clientSecret: string;
    }
  >
>;

export class StargateOAuthError extends Error {
  constructor() {
    super("OAuth login failed; start a new login attempt");
    this.name = "StargateOAuthError";
  }
}

const endpoints = {
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    profile: "https://api.github.com/user",
    scope: "read:user",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid",
  },
  wechat: {
    authorize: "https://open.weixin.qq.com/connect/qrconnect",
    token: "https://api.weixin.qq.com/sns/oauth2/access_token",
    scope: "snsapi_login",
  },
};

function validateToken(token: Record<string, unknown>) {
  if (
    token.error ||
    token.errcode ||
    typeof token.access_token !== "string" ||
    !token.access_token
  ) {
    throw new StargateOAuthError();
  }
}

const CALLBACK_PATH = /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;

export function createOAuth(options: {
  origin: string;
  apiKey: string;
  ns?: string | null;
  cookieName: string;
  providers?: OAuthProviders;
  callbackPath: string;
  fetch: typeof fetch;
  timeoutMs: number;
}) {
  if (!CALLBACK_PATH.test(options.callbackPath)) {
    throw new TypeError(
      "oauthCallbackPath must be a local path without a trailing slash"
    );
  }
  const cookieOptions = {
    httpOnly: true,
    secure: options.origin.startsWith("https:"),
    sameSite: "lax" as const,
    path: "/",
  };
  const sign = (value: string) =>
    createHmac("sha256", options.apiKey)
      .update(
        JSON.stringify([
          "stargate-oauth-v1",
          options.origin,
          options.ns ?? null,
          options.cookieName,
          value,
        ])
      )
      .digest("base64url");
  function config(provider: OAuthProvider) {
    if (!Object.hasOwn(endpoints, provider)) {
      throw new StargateOAuthError();
    }
    const credentials = options.providers?.[provider];
    if (!(credentials?.clientId && credentials.clientSecret)) {
      throw new StargateOAuthError();
    }
    return credentials;
  }
  const callback = (provider: OAuthProvider) =>
    `${options.origin}${options.callbackPath}/${provider}`;
  const cookie = (provider: OAuthProvider) =>
    `${options.cookieName}-oauth-${provider}`;
  async function json(
    url: string,
    init?: RequestInit
  ): Promise<Record<string, unknown>> {
    try {
      const response = await options.fetch(url, {
        ...init,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      if (!response.ok) {
        throw new StargateOAuthError();
      }
      const data: unknown = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new StargateOAuthError();
      }
      return data as Record<string, unknown>;
    } catch {
      // Do not leak token request URLs, secrets or provider responses into error pages/logs.
      throw new StargateOAuthError();
    }
  }
  async function start(provider: OAuthProvider): Promise<string> {
    const credentials = config(provider);
    const state = randomBytes(16).toString("hex");
    const verifier = randomBytes(32).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        state,
        verifier,
        provider,
        clientId: credentials.clientId,
        callback: callback(provider),
        expires: Date.now() + 600_000,
      })
    ).toString("base64url");
    (await cookies()).set(cookie(provider), `${payload}.${sign(payload)}`, {
      ...cookieOptions,
      maxAge: 600,
    });
    const url = new URL(endpoints[provider].authorize);
    url.search = new URLSearchParams({
      [provider === "wechat" ? "appid" : "client_id"]: credentials.clientId,
      redirect_uri: callback(provider),
      response_type: "code",
      scope: endpoints[provider].scope,
      state,
      ...(provider === "wechat"
        ? {}
        : {
            code_challenge: createHash("sha256")
              .update(verifier)
              .digest("base64url"),
            code_challenge_method: "S256",
          }),
    }).toString();
    if (provider === "wechat") {
      url.hash = "wechat_redirect";
    }
    return url.toString();
  }
  async function readTransaction(provider: OAuthProvider, request: Request) {
    const credentials = config(provider);
    const url = new URL(request.url);
    const jar = await cookies();
    const saved = jar.get(cookie(provider))?.value;
    jar.set(cookie(provider), "", { ...cookieOptions, maxAge: 0 });
    if (
      request.method !== "GET" ||
      url.origin + url.pathname !== callback(provider) ||
      !saved
    ) {
      throw new StargateOAuthError();
    }
    const [payload, signature, extra] = saved.split(".");
    if (!(payload && signature) || extra !== undefined) {
      throw new StargateOAuthError();
    }
    const expected = Buffer.from(sign(payload));
    const actual = Buffer.from(signature);
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw new StargateOAuthError();
    }
    let transaction: {
      state: string;
      verifier: string;
      provider: string;
      clientId: string;
      callback: string;
      expires: number;
    };
    try {
      transaction = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8")
      );
    } catch {
      throw new StargateOAuthError();
    }
    const code = url.searchParams.get("code");
    if (
      !transaction ||
      transaction.provider !== provider ||
      transaction.clientId !== credentials.clientId ||
      transaction.callback !== callback(provider) ||
      !(transaction.expires > Date.now()) ||
      transaction.state !== url.searchParams.get("state") ||
      url.searchParams.getAll("state").length !== 1 ||
      !code ||
      code.length > 4096 ||
      url.searchParams.getAll("code").length !== 1 ||
      url.searchParams.has("error")
    ) {
      throw new StargateOAuthError();
    }
    return { code, verifier: transaction.verifier };
  }
  async function complete(provider: OAuthProvider, request: Request) {
    const credentials = config(provider);
    const { code, verifier } = await readTransaction(provider, request);
    let subject: unknown;
    if (provider === "wechat") {
      const query = new URLSearchParams({
        appid: credentials.clientId,
        secret: credentials.clientSecret,
        code,
        grant_type: "authorization_code",
      });
      const token = await json(`${endpoints.wechat.token}?${query}`);
      validateToken(token);
      // openid is stable within this AppID; never switch identity keys when unionid appears later.
      subject = token.openid;
    } else {
      const token = await json(endpoints[provider].token, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code,
          grant_type: "authorization_code",
          redirect_uri: callback(provider),
          code_verifier: verifier,
        }).toString(),
      });
      validateToken(token);
      const profile = await json(endpoints[provider].profile, {
        headers: {
          authorization: `Bearer ${token.access_token}`,
          accept: "application/json",
          "user-agent": "next-stargate",
        },
      });
      if (provider === "google") {
        subject = profile.sub;
      } else if (Number.isSafeInteger(profile.id) && Number(profile.id) > 0) {
        subject = String(profile.id);
      }
    }
    if (typeof subject !== "string" || !subject || subject.length > 256) {
      throw new StargateOAuthError();
    }
    return { provider, clientId: credentials.clientId, subject };
  }
  return { start, complete };
}
