import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import type { Tokens } from "@36node/stargate-sdk";

/** Everything a token response carries except the refresh key. */
export type AccessState = Omit<Tokens, "refreshKey">;

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function live(state: AccessState, ns: string | null, deadline: number) {
  return (
    typeof state.accountId === "string" &&
    typeof state.sessionId === "string" &&
    typeof state.accessToken === "string" &&
    state.ns === ns &&
    Date.parse(state.accessTokenExpiresAt) > deadline &&
    Date.parse(state.refreshExpiresAt) > Date.now()
  );
}

/**
 * Encrypts the access state kept in the browser. The application cannot verify
 * Stargate's access token signature, so this authenticated encryption is what
 * makes the cookie trustworthy without a service call.
 */
export function createSeal(options: {
  secret?: string;
  apiKey: string;
  ns: string | null;
  cookieName: string;
}) {
  if (options.secret !== undefined && options.secret.length < 32) {
    throw new TypeError("cookieSecret must contain at least 32 characters");
  }
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      options.secret ?? options.apiKey,
      "",
      "stargate-session-cookie-v1",
      32
    )
  );
  // Binding the namespace and cookie name makes a cookie minted for another
  // application fail authentication even when both share one secret.
  const context = Buffer.from(
    JSON.stringify(["stargate-session-v1", options.ns, options.cookieName])
  );

  function seal(tokens: Tokens): string {
    const { refreshKey: _refreshKey, ...state } = tokens;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(context);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(state), "utf8"),
      cipher.final(),
    ]);
    const sealed = Buffer.concat([iv, body, cipher.getAuthTag()]);
    return `${VERSION}.${sealed.toString("base64url")}`;
  }

  /**
   * Returns the verified state, or null when a refresh is required. A token
   * within marginMs of expiry is treated as expired.
   */
  function open(value: string | undefined, marginMs = 0): AccessState | null {
    if (!value?.startsWith(`${VERSION}.`)) {
      return null;
    }
    try {
      const raw = Buffer.from(value.slice(VERSION.length + 1), "base64url");
      if (raw.length <= IV_BYTES + TAG_BYTES) {
        return null;
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        raw.subarray(0, IV_BYTES)
      );
      decipher.setAAD(context);
      decipher.setAuthTag(raw.subarray(-TAG_BYTES));
      const state = JSON.parse(
        Buffer.concat([
          decipher.update(raw.subarray(IV_BYTES, -TAG_BYTES)),
          decipher.final(),
        ]).toString("utf8")
      ) as AccessState;
      return live(state, options.ns, Date.now() + marginMs) ? state : null;
    } catch {
      return null;
    }
  }

  return {
    seal,
    open,
    /** Identifies this key and context without revealing either. */
    scope: createHash("sha256").update(key).update(context).digest("hex"),
  };
}
