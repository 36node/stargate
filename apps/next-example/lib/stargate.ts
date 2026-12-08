import "server-only";

import { createNextStargate, type OAuthProviders } from "@36node/next-stargate";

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
  });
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
