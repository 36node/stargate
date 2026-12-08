import { z } from "zod";

import { fail } from "./errors.js";
export const namespace = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/)
  .nullable();
export function parseNs(value: unknown): string | null {
  const result = namespace.safeParse(value === undefined ? null : value);
  if (!result.success) {
    return fail("NS_INVALID");
  }
  return result.data;
}
const username = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9._-]*$/)
  .nullable();
const phone = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^\+?\d+$/)
  .nullable();
const email = z.string().trim().toLowerCase().email().max(254).nullable();
export const password = z.string().min(8).max(256);
export const createAccount = z
  .strictObject({
    username: username.optional(),
    phone: phone.optional(),
    email: email.optional(),
    password,
    active: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .refine(
    (v) => v.username || v.phone || v.email,
    "At least one login identifier is required"
  );
export const patchAccount = z
  .strictObject({
    username: username.optional(),
    phone: phone.optional(),
    email: email.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0);
export const login = z.strictObject({
  login: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(256),
});
export const refresh = z.strictObject({
  refreshKey: z.string().min(1).max(256),
});
export const changePassword = z.strictObject({
  currentPassword: z.string().min(1).max(256),
  newPassword: password,
});
export const resetPassword = z.strictObject({ password });
export const batch = z.strictObject({
  accountIds: z.array(z.string().min(1).max(128)).min(1).max(100),
});
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    return fail("INPUT_INVALID");
  }
  return result.data;
}
const DIGITS = /^\d+$/;
export function pagination(query: URLSearchParams) {
  const read = (name: string, fallback: number, max: number) => {
    if (query.getAll(name).length > 1) {
      return fail("PAGE_INVALID");
    }
    const raw = query.get(name);
    if (raw !== null && !DIGITS.test(raw)) {
      return fail("PAGE_INVALID");
    }
    const value = raw === null ? fallback : Number(raw);
    if (
      !Number.isSafeInteger(value) ||
      value < (name === "limit" ? 1 : 0) ||
      value > max
    ) {
      return fail("PAGE_INVALID");
    }
    return value;
  };
  return {
    limit: read("limit", 20, 100),
    offset: read("offset", 0, 1_000_000),
  };
}

/** Trusted server assertion: never accept these fields directly from a browser. */
export const externalLogin = z.strictObject({
  provider: z.enum(["github", "google", "wechat"]),
  clientId: z.string().min(1).max(256),
  subject: z.string().min(1).max(256),
});
