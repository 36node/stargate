import { createHash, generateKeyPairSync } from "node:crypto";

import { decodeProtectedHeader, SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { equal, hashPassword, verifyPassword } from "../src/crypto.js";
import { createJwt } from "../src/jwt.js";
import {
  createAccount,
  pagination,
  parse,
  parseNs,
} from "../src/validation.js";

describe("namespace and inputs", () => {
  it("omitted and null use default, never wildcard", () => {
    expect(parseNs(undefined)).toBe(null);
    expect(parseNs(null)).toBe(null);
    expect(parseNs("shop-admin")).toBe("shop-admin");
  });
  it.each([
    "",
    " ",
    "a/b",
    "a\nb",
    "x".repeat(129),
    42,
  ])("rejects invalid namespace %j", (ns) =>
    expect(() => parseNs(ns)).toThrow());
  it("accepts a phone-only account; requires one identifier", () => {
    expect(
      parse(createAccount, { phone: " 13800000000 ", password: "password123" })
        .phone
    ).toBe("13800000000");
    expect(() => parse(createAccount, { password: "password123" })).toThrow();
  });
  it("rejects runtime ns overrides and unknown fields", () =>
    expect(() =>
      parse(createAccount, {
        username: "name",
        password: "password123",
        ns: "other",
      })
    ).toThrow());
  it("normalizes identifiers, not passwords", () => {
    const input = parse(createAccount, {
      email: " Person@Example.com ",
      password: " password ",
    });
    expect(input.email).toBe("person@example.com");
    expect(input.password).toBe(" password ");
  });
  it.each([
    "limit=0",
    "limit=101",
    "offset=-1",
    "limit=1&limit=2",
    "offset=1.5",
  ])("rejects invalid pagination %s", (q) =>
    expect(() => pagination(new URLSearchParams(q))).toThrow());
});
describe("credentials", () => {
  it("salts and verifies scrypt hashes", async () => {
    const first = await hashPassword("password123");
    expect(await hashPassword("password123")).not.toBe(first);
    expect(await verifyPassword("password123", first, "scrypt")).toBe(true);
    expect(await verifyPassword("wrong", first, "scrypt")).toBe(false);
    expect(await verifyPassword("anything", "corrupted", "scrypt")).toBe(false);
  });
  it("verifies legacy migration credentials", async () => {
    const salt = "abcdefghijklm";
    const hash =
      salt + createHash("md5").update(`oldpass${salt}`).digest("hex");
    expect(await verifyPassword("oldpass", hash, "legacy-md5")).toBe(true);
    expect(await verifyPassword("wrong", hash, "legacy-md5")).toBe(false);
  });
  it("compares service keys without length leakage", () => {
    expect(equal("a", "long")).toBe(false);
    expect(equal("a", "a")).toBe(true);
  });
  it("fails startup for missing, shared, weak or invalid configuration", () => {
    expect(() => loadConfig({})).toThrow();
    const good = {
      AUTH_DATABASE_URL: "postgresql://localhost/test",
      AUTH_API_KEY: "a".repeat(32),
      AUTH_JWT_SECRET: "b".repeat(32),
      AUTH_CREDENTIAL_SECRET: "c".repeat(32),
    };
    expect(loadConfig(good).port).toBe(9528);
    expect(() =>
      loadConfig({ ...good, AUTH_JWT_SECRET: good.AUTH_API_KEY })
    ).toThrow();
    expect(() => loadConfig({ ...good, AUTH_API_KEY: "short" })).toThrow();
    expect(() => loadConfig({ ...good, AUTH_PORT: "0" })).toThrow();
  });
});

const ecPair = () =>
  generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
const claims = { sub: "account", sid: "session", ns: null };
const nowSeconds = () => Math.floor(Date.now() / 1000);

describe("JWT signing keys", () => {
  const base = {
    AUTH_DATABASE_URL: "postgresql://localhost/test",
    AUTH_API_KEY: "a".repeat(32),
    AUTH_CREDENTIAL_SECRET: "c".repeat(32),
  };
  it("needs a secret or a private key and validates the key at startup", () => {
    const { privateKey } = ecPair();
    expect(() => loadConfig(base)).toThrow("AUTH_JWT_SECRET or");
    const asymmetric = loadConfig({
      ...base,
      AUTH_JWT_PRIVATE_KEY: privateKey,
    });
    expect(asymmetric.jwtSecret).toBeUndefined();
    expect(asymmetric.jwtPrivateKey).toContain("BEGIN PRIVATE KEY");
    const both = loadConfig({
      ...base,
      AUTH_JWT_SECRET: "b".repeat(32),
      AUTH_JWT_PRIVATE_KEY: privateKey,
    });
    expect(both.jwtSecret).toBe("b".repeat(32));
    expect(() =>
      loadConfig({ ...base, AUTH_JWT_PRIVATE_KEY: "not a key" })
    ).toThrow("PEM");
    const rsa = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    expect(() =>
      loadConfig({ ...base, AUTH_JWT_PRIVATE_KEY: rsa.privateKey })
    ).toThrow("P-256");
    // A weak secret is still rejected next to a valid private key.
    expect(() =>
      loadConfig({
        ...base,
        AUTH_JWT_SECRET: "short",
        AUTH_JWT_PRIVATE_KEY: privateKey,
      })
    ).toThrow("32 bytes");
  });
  it("accepts a private key with escaped newlines or as base64", () => {
    const { privateKey } = ecPair();
    const expected = loadConfig({ ...base, AUTH_JWT_PRIVATE_KEY: privateKey });
    for (const encoded of [
      privateKey.replaceAll("\n", "\\n"),
      Buffer.from(privateKey).toString("base64"),
    ]) {
      expect(
        loadConfig({ ...base, AUTH_JWT_PRIVATE_KEY: encoded }).jwtPrivateKey
      ).toBe(expected.jwtPrivateKey);
    }
  });
  it("signs HS256 with only a secret and publishes no keys", async () => {
    const jwt = createJwt({ secret: "s".repeat(32) });
    const token = await jwt.sign(claims, nowSeconds(), nowSeconds() + 60);
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: "HS256" });
    expect(jwt.jwks).toEqual({ keys: [] });
    expect(await jwt.verify(token)).toMatchObject({ sub: "account" });
  });
  it("signs ES256 with a private key and publishes the public key only", async () => {
    const { privateKey } = ecPair();
    const jwt = createJwt({ privateKey });
    const token = await jwt.sign(claims, nowSeconds(), nowSeconds() + 60);
    const [key] = jwt.jwks.keys;
    expect(decodeProtectedHeader(token)).toMatchObject({
      alg: "ES256",
      kid: key?.kid,
    });
    expect(Object.keys(key ?? {}).sort()).toEqual(
      ["alg", "crv", "kid", "kty", "use", "x", "y"].sort()
    );
    expect(await jwt.verify(token)).toMatchObject({ sid: "session", ns: null });
    // The same key always gets the same id.
    expect(createJwt({ privateKey }).jwks.keys[0]?.kid).toBe(key?.kid);
  });
  it("accepts both algorithms only while both keys are configured", async () => {
    const { privateKey } = ecPair();
    const secret = "s".repeat(32);
    const old = await createJwt({ secret }).sign(
      claims,
      nowSeconds(),
      nowSeconds() + 60
    );
    const current = await createJwt({ privateKey }).sign(
      claims,
      nowSeconds(),
      nowSeconds() + 60
    );
    const transition = createJwt({ secret, privateKey });
    expect(await transition.verify(old)).toMatchObject({ sub: "account" });
    expect(await transition.verify(current)).toMatchObject({ sub: "account" });
    // Once the secret is removed, tokens it signed stop verifying.
    await expect(createJwt({ privateKey }).verify(old)).rejects.toThrow();
    await expect(createJwt({ secret }).verify(current)).rejects.toThrow();
  });
  it("rejects a token HMAC-signed with the public key, and unsigned tokens", async () => {
    const { privateKey, publicKey } = ecPair();
    const payload = {
      ...claims,
      iss: "stargate-auth",
      aud: "stargate-auth",
      iat: nowSeconds(),
      exp: nowSeconds() + 60,
    };
    const forged = await new SignJWT(payload)
      .setProtectedHeader({ alg: "HS256" })
      .sign(new TextEncoder().encode(publicKey));
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "none" })}.${encode(payload)}.`;
    for (const jwt of [
      createJwt({ privateKey }),
      createJwt({ privateKey, secret: "s".repeat(32) }),
    ]) {
      await expect(jwt.verify(forged)).rejects.toThrow();
      await expect(jwt.verify(unsigned)).rejects.toThrow();
    }
  });
});
