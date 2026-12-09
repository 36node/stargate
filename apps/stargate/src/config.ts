import { parsePrivateKey } from "./jwt.js";

export type Config = {
  databaseUrl: string;
  apiKey: string;
  /** HS256 secret. Verifies only when a private key is also configured. */
  jwtSecret?: string;
  /** PEM encoded EC P-256 private key; tokens are then signed with ES256. */
  jwtPrivateKey?: string;
  credentialSecret: string;
  tokenTtl: number;
  sessionTtl: number;
  maxFailures: number;
  lockSeconds: number;
  port: number;
  host: string;
};
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string) => {
    const value = env[name];
    if (!value) {
      throw new Error(`${name} is required`);
    }
    return value;
  };
  const number = (name: string, fallback: number, max: number) => {
    const raw = env[name];
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      throw new Error(`${name} is invalid`);
    }
    return value;
  };
  const apiKey = required("AUTH_API_KEY");
  const jwtSecret = env.AUTH_JWT_SECRET || undefined;
  const rawPrivateKey = env.AUTH_JWT_PRIVATE_KEY || undefined;
  if (!(jwtSecret || rawPrivateKey)) {
    throw new Error("AUTH_JWT_SECRET or AUTH_JWT_PRIVATE_KEY is required");
  }
  // Fail at startup rather than on the first login.
  const jwtPrivateKey = rawPrivateKey
    ? parsePrivateKey(rawPrivateKey)
        .export({ type: "pkcs8", format: "pem" })
        .toString()
    : undefined;
  const credentialSecret = required("AUTH_CREDENTIAL_SECRET");
  const secrets = [apiKey, credentialSecret, ...(jwtSecret ? [jwtSecret] : [])];
  if (secrets.some((v) => Buffer.byteLength(v) < 32)) {
    throw new Error("Auth secrets must contain at least 32 bytes");
  }
  if (new Set(secrets).size !== secrets.length) {
    throw new Error("Auth secrets must be distinct");
  }
  return {
    databaseUrl: required("AUTH_DATABASE_URL"),
    apiKey,
    jwtSecret,
    jwtPrivateKey,
    credentialSecret,
    tokenTtl: number("AUTH_ACCESS_TOKEN_TTL", 900, 86_400),
    sessionTtl: number("AUTH_SESSION_TTL", 604_800, 31_536_000),
    maxFailures: number("AUTH_MAX_FAILURES", 5, 100),
    lockSeconds: number("AUTH_LOCK_SECONDS", 900, 86_400),
    port: number("AUTH_PORT", 9528, 65_535),
    host: env.AUTH_HOST ?? "127.0.0.1",
  };
}
