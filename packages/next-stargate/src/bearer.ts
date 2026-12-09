import { createPublicKey, type KeyObject } from "node:crypto";

import type { Jwks } from "@36node/stargate-sdk";
import {
  type CryptoKey,
  decodeProtectedHeader,
  importJWK,
  type JWTPayload,
  jwtVerify,
} from "jose";

import type { StargateSession } from "./types.js";

/**
 * How access tokens sent in an Authorization header are verified. Match the
 * Stargate deployment:
 *
 * - `jwtSecret`: Stargate signs with AUTH_JWT_SECRET (HS256). Whoever holds this
 *   secret can forge tokens for any account and namespace.
 * - `publicKey`: Stargate signs with AUTH_JWT_PRIVATE_KEY (ES256); the PEM
 *   encoded public key is configured here.
 * - `jwks`: as `publicKey`, but the key is fetched from Stargate and refreshed
 *   when Stargate starts signing with a new one.
 *
 * `jwtSecret` may be combined with `publicKey` or `jwks` while Stargate moves
 * from HS256 to ES256, so tokens of both kinds are accepted during the switch.
 */
export type BearerOptions = {
  jwtSecret?: string;
  publicKey?: string;
  jwks?: true;
};

type Key = KeyObject | CryptoKey | Uint8Array;
type Algorithm = "HS256" | "ES256";
/** Undefined means no configured key can verify this token. */
type Resolver = (
  kid: string | undefined
) => Promise<Key | undefined> | Key | undefined;

const ISSUER = "stargate-auth";
const SCHEME = /^bearer(?:\s+(.*))?$/i;
const PEM = /^-----BEGIN [A-Z ]+-----/;
/** An unknown key id triggers at most one fetch per interval. */
const JWKS_COOLDOWN_MS = 60_000;

type KeySet = { keys: Map<string, Key>; fetchedAt: number };
// Instances are often created per call, so fetched keys are shared by scope.
const keySets = new Map<string, KeySet>();
const loading = new Map<string, Promise<KeySet>>();

function publicKeyFromPem(raw: string): KeyObject {
  const text = raw.trim().replaceAll("\\n", "\n");
  let key: KeyObject;
  try {
    // createPublicKey would silently derive a public key from a private one.
    if (!PEM.test(text) || text.includes("PRIVATE KEY")) {
      throw new TypeError("not a public key PEM");
    }
    key = createPublicKey(text);
  } catch {
    throw new TypeError("bearer.publicKey must be a PEM encoded public key");
  }
  if (
    key.type !== "public" ||
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new TypeError("bearer.publicKey must be an EC P-256 (ES256) key");
  }
  return key;
}

async function importKeys(jwks: Jwks): Promise<KeySet> {
  const keys = new Map<string, Key>();
  for (const jwk of jwks.keys) {
    if (jwk.kty === "EC" && jwk.crv === "P-256" && jwk.kid) {
      keys.set(jwk.kid, (await importJWK(jwk, "ES256")) as Key);
    }
  }
  return { keys, fetchedAt: Date.now() };
}

function remoteKeys(scope: string, load: () => Promise<Jwks>): Resolver {
  /** A failed fetch rejects and is not cached: an outage is not a sign-out. */
  function fetchKeys() {
    let pending = loading.get(scope);
    if (!pending) {
      pending = load()
        .then(importKeys)
        .then((set) => {
          keySets.set(scope, set);
          return set;
        })
        .finally(() => loading.delete(scope));
      loading.set(scope, pending);
    }
    return pending;
  }
  return async (kid) => {
    if (!kid) {
      return;
    }
    const known = keySets.get(scope);
    const hit = known?.keys.get(kid);
    if (hit || (known && Date.now() - known.fetchedAt < JWKS_COOLDOWN_MS)) {
      return hit;
    }
    return (await fetchKeys()).keys.get(kid);
  };
}

function secretKey(jwtSecret: unknown): Resolver {
  if (typeof jwtSecret !== "string" || Buffer.byteLength(jwtSecret) < 32) {
    throw new TypeError("bearer.jwtSecret must contain at least 32 bytes");
  }
  // Stargate signs with the UTF-8 bytes of AUTH_JWT_SECRET.
  const secret = new TextEncoder().encode(jwtSecret);
  return () => secret;
}

/** One key source per algorithm, so each key verifies exactly one algorithm. */
function resolvers(
  options: BearerOptions,
  scope: string,
  load: () => Promise<Jwks>
): Map<string, Resolver> {
  const byAlgorithm = new Map<Algorithm, Resolver>();
  if (options.jwtSecret !== undefined) {
    byAlgorithm.set("HS256", secretKey(options.jwtSecret));
  }
  if (options.publicKey !== undefined && options.jwks !== undefined) {
    throw new TypeError("bearer takes either publicKey or jwks, not both");
  }
  if (options.publicKey !== undefined) {
    const key = publicKeyFromPem(options.publicKey);
    byAlgorithm.set("ES256", () => key);
  }
  if (options.jwks !== undefined) {
    if (options.jwks !== true) {
      throw new TypeError("bearer.jwks must be true");
    }
    byAlgorithm.set("ES256", remoteKeys(scope, load));
  }
  if (byAlgorithm.size === 0) {
    throw new TypeError("bearer needs jwtSecret, publicKey or jwks");
  }
  return byAlgorithm;
}

function session(payload: JWTPayload, ns: string | null) {
  if (
    payload.ns !== ns ||
    typeof payload.sub !== "string" ||
    typeof payload.sid !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  return {
    accountId: payload.sub,
    sessionId: payload.sid,
    ns,
    // A token carries only its own expiry, not the session's.
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  } satisfies StargateSession;
}

export function createBearer(config: {
  options: BearerOptions | undefined;
  ns: string | null;
  /** Identifies the Stargate deployment whose keys are cached. */
  scope: string;
  loadJwks: () => Promise<Jwks>;
}) {
  const keys = config.options
    ? resolvers(config.options, config.scope, config.loadJwks)
    : undefined;

  /** The credentials of a Bearer header, or undefined for any other request. */
  function token(authorization: string | null): string | undefined {
    if (!(keys && authorization)) {
      return;
    }
    const match = SCHEME.exec(authorization.trim());
    return match ? (match[1] ?? "").trim() : undefined;
  }

  /**
   * Undefined: the request carries no Bearer header. Null: it does, and the
   * token is not valid here. The token is verified locally, so a revoked
   * session is accepted until its access token expires.
   */
  async function read(
    authorization: string | null
  ): Promise<StargateSession | null | undefined> {
    const credentials = token(authorization);
    if (!keys || credentials === undefined) {
      return;
    }
    let header: ReturnType<typeof decodeProtectedHeader>;
    try {
      header = decodeProtectedHeader(credentials);
    } catch {
      return null;
    }
    // The key follows from the algorithm and verifies only that algorithm: a
    // public key is never accepted as an HMAC secret.
    const { alg, kid } = header;
    const key = alg ? await keys.get(alg)?.(kid) : undefined;
    if (!(alg && key)) {
      return null;
    }
    try {
      const { payload } = await jwtVerify(credentials, key, {
        algorithms: [alg],
        issuer: ISSUER,
        audience: ISSUER,
        requiredClaims: ["exp", "iat", "sub", "sid", "ns"],
      });
      return session(payload, config.ns);
    } catch {
      return null;
    }
  }

  return { token, read };
}

/** Test hook: forget fetched keys. */
export function resetBearerKeys() {
  keySets.clear();
  loading.clear();
}
