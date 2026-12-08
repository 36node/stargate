import "server-only";

import { createNextStargate } from "@36node/next-stargate";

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
  });
}
