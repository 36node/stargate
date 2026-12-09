import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
} from "node:crypto";

import {
  decodeProtectedHeader,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from "jose";

const ISSUER = "stargate-auth";
const PEM = /^-----BEGIN [A-Z ]+-----/;

/**
 * Accepts the PEM itself, a PEM with literal "\n" sequences, or the PEM encoded
 * as base64, because many environment files cannot carry a multi-line value.
 */
export function normalizePem(raw: string): string {
  const text = raw.trim().replaceAll("\\n", "\n");
  if (PEM.test(text)) {
    return text;
  }
  const decoded = Buffer.from(text, "base64").toString("utf8").trim();
  if (PEM.test(decoded)) {
    return decoded;
  }
  throw new Error("AUTH_JWT_PRIVATE_KEY must be a PEM encoded private key");
}

export function parsePrivateKey(raw: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(normalizePem(raw));
  } catch {
    throw new Error("AUTH_JWT_PRIVATE_KEY must be a PEM encoded private key");
  }
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("AUTH_JWT_PRIVATE_KEY must be an EC P-256 (ES256) key");
  }
  return key;
}

export type PublicJwk = {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  kid: string;
  alg: "ES256";
  use: "sig";
};

type Claims = { sub: string; sid: string; ns: string | null };

export type JwtKeys = {
  secret?: string;
  privateKey?: string;
};

export function createJwt(keys: JwtKeys) {
  const secret = keys.secret
    ? new TextEncoder().encode(keys.secret)
    : undefined;
  const privateKey = keys.privateKey
    ? parsePrivateKey(keys.privateKey)
    : undefined;
  const publicKey = privateKey ? createPublicKey(privateKey) : undefined;
  let publicJwk: PublicJwk | undefined;
  if (publicKey) {
    const { x, y } = publicKey.export({ format: "jwk" }) as {
      x: string;
      y: string;
    };
    // RFC 7638 thumbprint: required members in lexicographic order.
    const kid = createHash("sha256")
      .update(JSON.stringify({ crv: "P-256", kty: "EC", x, y }))
      .digest("base64url");
    publicJwk = {
      kty: "EC",
      crv: "P-256",
      x,
      y,
      kid,
      alg: "ES256",
      use: "sig",
    };
  }
  if (!(secret || privateKey)) {
    throw new Error("A JWT secret or private key is required");
  }

  /** The private key signs when present; the secret then only verifies. */
  function sign(claims: Claims, issuedAt: number, expiresAt: number) {
    const jwt = new SignJWT({ sid: claims.sid, ns: claims.ns })
      .setIssuer(ISSUER)
      .setAudience(ISSUER)
      .setSubject(claims.sub)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt);
    if (privateKey && publicJwk) {
      return jwt
        .setProtectedHeader({ alg: "ES256", typ: "JWT", kid: publicJwk.kid })
        .sign(privateKey);
    }
    return jwt
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .sign(secret as Uint8Array);
  }

  /**
   * The key is chosen from the token's algorithm and each key accepts exactly
   * one algorithm, so a public key can never be replayed as an HMAC secret.
   */
  async function verify(token: string): Promise<JWTPayload> {
    const { alg } = decodeProtectedHeader(token);
    const options = {
      issuer: ISSUER,
      audience: ISSUER,
      requiredClaims: ["exp", "iat", "sub", "sid", "ns"],
    };
    if (alg === "ES256" && publicKey) {
      return (
        await jwtVerify(token, publicKey, { ...options, algorithms: ["ES256"] })
      ).payload;
    }
    if (alg === "HS256" && secret) {
      return (
        await jwtVerify(token, secret, { ...options, algorithms: ["HS256"] })
      ).payload;
    }
    throw new Error("Unsupported token algorithm");
  }

  return {
    sign,
    verify,
    jwks: { keys: publicJwk ? [publicJwk] : [] },
  };
}
