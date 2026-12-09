import "server-only";

import {
  type BearerOptions,
  createNextStargate,
  type OAuthProviders,
} from "@36node/next-stargate";

function required(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name}`);
  }
  return value;
}

// Read at request time so next build needs no live service or deployment credentials.
export function stargate() {
  return createNextStargate({
    endpoint: required("STARGATE_ENDPOINT"),
    apiKey: required("STARGATE_API_KEY"),
    origin: required("APP_ORIGIN"),
    ns: process.env.STARGATE_NS || null,
    providers: oauthProviders(),
    bearer: bearerOptions(),
  });
}

/**
 * Optional: also accept `Authorization: Bearer <access token>` from clients
 * without cookies. Use the variable that matches how Stargate signs tokens.
 */
function bearerOptions(): BearerOptions | undefined {
  const options: BearerOptions = {};
  if (process.env.STARGATE_JWT_SECRET) {
    options.jwtSecret = process.env.STARGATE_JWT_SECRET;
  }
  if (process.env.STARGATE_BEARER === "jwks") {
    options.jwks = true;
  } else if (process.env.STARGATE_JWT_PUBLIC_KEY) {
    options.publicKey = process.env.STARGATE_JWT_PUBLIC_KEY;
  }
  return Object.keys(options).length > 0 ? options : undefined;
}

export function oauthProviders(): OAuthProviders {
  const providers: OAuthProviders = {};
  for (const [provider, prefix] of [
    ["github", "GITHUB"],
    ["google", "GOOGLE"],
    ["wechat", "WECHAT"],
  ] as const) {
    const clientId = process.env[`${prefix}_CLIENT_ID`];
    const clientSecret = process.env[`${prefix}_CLIENT_SECRET`];
    if (clientId && clientSecret) {
      providers[provider] = { clientId, clientSecret };
    }
  }
  return providers;
}
