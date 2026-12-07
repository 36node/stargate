import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const LEGACY_HASH = /^[a-zA-Z0-9]{13}[a-f0-9]{32}$/;
const SALT = /^[a-f0-9]{32}$/;
const KEY = /^[a-f0-9]{128}$/;
export function equal(left: string, right: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(left).digest(),
    createHash("sha256").update(right).digest()
  );
}
export function digest(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = (await derive(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${key.toString("hex")}`;
}
export async function verifyPassword(
  password: string,
  hash: string,
  algorithm: string
): Promise<boolean> {
  if (algorithm === "legacy-md5") {
    if (!LEGACY_HASH.test(hash)) {
      return false;
    }
    const legacySalt = hash.slice(0, 13);
    return equal(
      hash.slice(13),
      createHash("md5")
        .update(password + legacySalt)
        .digest("hex")
    );
  }
  const [kind, salt, key, extra] = hash.split("$");
  if (
    kind !== "scrypt" ||
    extra ||
    !salt ||
    !key ||
    !SALT.test(salt ?? "") ||
    !KEY.test(key ?? "")
  ) {
    return false;
  }
  const actual = (await derive(password, salt, 64)) as Buffer;
  return timingSafeEqual(actual, Buffer.from(key, "hex"));
}
