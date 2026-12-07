export type Config = {
  databaseUrl: string;
  apiKey: string;
  jwtSecret: string;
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
  const jwtSecret = required("AUTH_JWT_SECRET");
  const credentialSecret = required("AUTH_CREDENTIAL_SECRET");
  if (
    [apiKey, jwtSecret, credentialSecret].some((v) => Buffer.byteLength(v) < 32)
  ) {
    throw new Error("Auth secrets must contain at least 32 bytes");
  }
  if (new Set([apiKey, jwtSecret, credentialSecret]).size !== 3) {
    throw new Error("Auth secrets must be distinct");
  }
  return {
    databaseUrl: required("AUTH_DATABASE_URL"),
    apiKey,
    jwtSecret,
    credentialSecret,
    tokenTtl: number("AUTH_ACCESS_TOKEN_TTL", 900, 86_400),
    sessionTtl: number("AUTH_SESSION_TTL", 604_800, 31_536_000),
    maxFailures: number("AUTH_MAX_FAILURES", 5, 100),
    lockSeconds: number("AUTH_LOCK_SECONDS", 900, 86_400),
    port: number("AUTH_PORT", 9528, 65_535),
    host: env.AUTH_HOST ?? "127.0.0.1",
  };
}
