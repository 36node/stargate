import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { equal, hashPassword, verifyPassword } from "../src/crypto.js";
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
