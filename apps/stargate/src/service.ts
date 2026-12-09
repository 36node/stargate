import { randomBytes, randomUUID } from "node:crypto";

import { jwtVerify, SignJWT } from "jose";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { Config } from "./config.js";
import { digest, hashPassword, verifyPassword } from "./crypto.js";
import { transaction } from "./database.js";
import { AuthError, fail } from "./errors.js";
import {
  batch as batchSchema,
  changePassword as changePasswordSchema,
  createAccount as createAccountSchema,
  externalLogin as externalLoginSchema,
  login as loginSchema,
  parse,
  patchAccount as patchAccountSchema,
  refresh as refreshSchema,
  resetPassword as resetPasswordSchema,
} from "./validation.js";

type Db = Pool | PoolClient;
type AccountRow = QueryResultRow & {
  id: string;
  ns: string | null;
  username: string | null;
  phone: string | null;
  email: string | null;
  active: boolean;
  password_hash: string;
  password_algorithm: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
};
export type Context = { ns: string | null; requestId: string };
export function publicAccount(a: AccountRow) {
  return {
    id: a.id,
    ns: a.ns,
    username: a.username,
    phone: a.phone,
    email: a.email,
    active: a.active,
    createdAt: a.created_at.toISOString(),
    updatedAt: a.updated_at.toISOString(),
  };
}
export class AuthService {
  private readonly jwtKey: Uint8Array;
  private readonly dummyHash = hashPassword(randomBytes(32).toString("hex"));
  readonly pool: Pool;
  readonly config: Config;
  constructor(pool: Pool, config: Config) {
    this.pool = pool;
    this.config = config;
    this.jwtKey = new TextEncoder().encode(config.jwtSecret);
  }

  // biome-ignore lint/nursery/useMaxParams: explicit audit fields mirror the stored event
  private async audit(
    db: Db,
    ctx: Context,
    event: string,
    accountId?: string,
    sessionId?: string
  ) {
    await db.query(
      "INSERT INTO auth.audit(ns,event,account_id,session_id,request_id) VALUES($1,$2,$3,$4,$5)",
      [ctx.ns, event, accountId ?? null, sessionId ?? null, ctx.requestId]
    );
  }
  private async account(
    db: Db,
    ctx: Context,
    id: string,
    lock = false
  ): Promise<AccountRow> {
    const result = await db.query<AccountRow>(
      `SELECT * FROM auth.accounts WHERE id=$1 AND ns IS NOT DISTINCT FROM $2 AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`,
      [id, ctx.ns]
    );
    if (!result.rows[0]) {
      return fail("ACCOUNT_NOT_FOUND", 404);
    }
    return result.rows[0];
  }
  private failureKey(ctx: Context, kind: string, identifier: string) {
    return digest(
      this.config.credentialSecret,
      JSON.stringify([ctx.ns, kind, identifier])
    );
  }
  private async checkFailures(key: string, code: string) {
    const result = await this.pool.query(
      "SELECT attempts FROM auth.failures WHERE key=$1 AND expires_at > now()",
      [key]
    );
    if (result.rows[0]?.attempts >= this.config.maxFailures) {
      fail(code, 429);
    }
  }
  private async recordFailure(
    ctx: Context,
    key: string,
    event: string,
    accountId?: string
  ) {
    // Bound storage for expired counters without allowing old attempts to lock out indefinitely.
    await this.pool.query(
      "DELETE FROM auth.failures WHERE key IN (SELECT key FROM auth.failures WHERE expires_at <= now() LIMIT 100)"
    );
    await this.pool.query(
      `INSERT INTO auth.failures(key,attempts,expires_at) VALUES($1,1,now()+$2 * interval '1 second')
      ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN auth.failures.expires_at<=now() THEN 1 ELSE auth.failures.attempts+1 END,
      expires_at=CASE WHEN auth.failures.expires_at<=now() THEN EXCLUDED.expires_at ELSE auth.failures.expires_at END`,
      [key, this.config.lockSeconds]
    );
    await this.audit(this.pool, ctx, event, accountId);
  }
  async createAccount(ctx: Context, raw: unknown) {
    const input = parse(createAccountSchema, raw);
    const normalized = {
      username: input.username ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      active: input.active ?? true,
    };
    const fingerprint = digest(
      this.config.credentialSecret,
      JSON.stringify({ ...normalized, password: input.password })
    );
    const passwordHash = await hashPassword(input.password);
    return transaction(this.pool, async (db) => {
      if (input.idempotencyKey) {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          JSON.stringify([ctx.ns, input.idempotencyKey]),
        ]);
        const previous = await db.query(
          "SELECT * FROM auth.idempotency WHERE ns_key=$1 AND key=$2 AND expires_at>now()",
          [ctx.ns ?? "", input.idempotencyKey]
        );
        if (previous.rows[0]) {
          if (previous.rows[0].fingerprint !== fingerprint) {
            return fail("IDEMPOTENCY_CONFLICT", 409);
          }
          return publicAccount(
            await this.account(db, ctx, previous.rows[0].account_id)
          );
        }
      }
      const result = await db.query<AccountRow>(
        `INSERT INTO auth.accounts(id,ns,username,phone,email,active,password_hash,password_algorithm)
        VALUES($1,$2,$3,$4,$5,$6,$7,'scrypt') RETURNING *`,
        [
          randomUUID(),
          ctx.ns,
          normalized.username,
          normalized.phone,
          normalized.email,
          normalized.active,
          passwordHash,
        ]
      );
      const account = result.rows[0];
      if (!account) {
        throw new Error("Insert returned no account");
      }
      if (input.idempotencyKey) {
        await db.query(
          `INSERT INTO auth.idempotency(ns_key,key,fingerprint,account_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '24 hours')
        ON CONFLICT(ns_key,key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,account_id=EXCLUDED.account_id,expires_at=EXCLUDED.expires_at`,
          [ctx.ns ?? "", input.idempotencyKey, fingerprint, account.id]
        );
      }
      await this.audit(db, ctx, "account.created", account.id);
      return publicAccount(account);
    });
  }
  async getAccount(ctx: Context, id: string) {
    return publicAccount(await this.account(this.pool, ctx, id));
  }
  listAccounts(ctx: Context, limit: number, offset: number) {
    // Count and page share one snapshot.
    return transaction(this.pool, async (db) => {
      await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const count = await db.query(
        "SELECT count(*)::int AS total FROM auth.accounts WHERE ns IS NOT DISTINCT FROM $1 AND deleted_at IS NULL",
        [ctx.ns]
      );
      const result = await db.query<AccountRow>(
        "SELECT * FROM auth.accounts WHERE ns IS NOT DISTINCT FROM $1 AND deleted_at IS NULL ORDER BY created_at,id LIMIT $2 OFFSET $3",
        [ctx.ns, limit, offset]
      );
      return {
        data: result.rows.map(publicAccount),
        meta: { limit, offset, total: count.rows[0].total as number },
      };
    });
  }
  async batchGet(ctx: Context, raw: unknown) {
    const { accountIds } = parse(batchSchema, raw);
    const result = await this.pool.query<AccountRow>(
      "SELECT * FROM auth.accounts WHERE ns IS NOT DISTINCT FROM $1 AND id=ANY($2::text[]) AND deleted_at IS NULL",
      [ctx.ns, accountIds]
    );
    return result.rows.map(publicAccount);
  }
  patchAccount(ctx: Context, id: string, raw: unknown) {
    const patch = parse(patchAccountSchema, raw);
    return transaction(this.pool, async (db) => {
      const before = await this.account(db, ctx, id, true);
      const next = { ...before, ...patch };
      if (!(next.username || next.phone || next.email)) {
        return fail("IDENTIFIER_REQUIRED");
      }
      const result = await db.query<AccountRow>(
        "UPDATE auth.accounts SET username=$2,phone=$3,email=$4,active=$5,updated_at=now() WHERE id=$1 RETURNING *",
        [id, next.username, next.phone, next.email, next.active]
      );
      if (!next.active) {
        await db.query("DELETE FROM auth.sessions WHERE account_id=$1", [id]);
      }
      await this.audit(db, ctx, "account.updated", id);
      const account = result.rows[0];
      if (!account) {
        throw new Error("Update returned no account");
      }
      return publicAccount(account);
    });
  }
  async deleteAccount(ctx: Context, id: string) {
    await transaction(this.pool, async (db) => {
      const found = await db.query(
        "SELECT id,deleted_at FROM auth.accounts WHERE id=$1 AND ns IS NOT DISTINCT FROM $2 FOR UPDATE",
        [id, ctx.ns]
      );
      if (!found.rows[0]) {
        return fail("ACCOUNT_NOT_FOUND", 404);
      }
      if (found.rows[0].deleted_at) {
        return;
      }
      await db.query(
        "UPDATE auth.accounts SET active=false,deleted_at=now(),updated_at=now() WHERE id=$1",
        [id]
      );
      await db.query("DELETE FROM auth.sessions WHERE account_id=$1", [id]);
      await this.audit(db, ctx, "account.deleted", id);
    });
  }
  async resetPassword(ctx: Context, id: string, raw: unknown) {
    const input = parse(resetPasswordSchema, raw);
    const hash = await hashPassword(input.password);
    await transaction(this.pool, async (db) => {
      await this.account(db, ctx, id, true);
      await db.query(
        "UPDATE auth.accounts SET password_hash=$2,password_algorithm='scrypt',updated_at=now() WHERE id=$1",
        [id, hash]
      );
      await db.query("DELETE FROM auth.sessions WHERE account_id=$1", [id]);
      await this.audit(db, ctx, "password.reset", id);
    });
  }
  // biome-ignore lint/nursery/useMaxParams: token response joins account and session identity
  private async tokens(
    ctx: Context,
    accountId: string,
    sessionId: string,
    refreshKey: string,
    expiresAt: Date
  ) {
    const now = Math.floor(Date.now() / 1000);
    const expiry = Math.min(
      now + this.config.tokenTtl,
      Math.floor(expiresAt.getTime() / 1000)
    );
    const accessToken = await new SignJWT({ sid: sessionId, ns: ctx.ns })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer("stargate-auth")
      .setAudience("stargate-auth")
      .setSubject(accountId)
      .setIssuedAt(now)
      .setExpirationTime(expiry)
      .sign(this.jwtKey);
    return {
      accountId,
      ns: ctx.ns,
      sessionId,
      accessToken,
      accessTokenExpiresAt: new Date(expiry * 1000).toISOString(),
      refreshKey,
      refreshExpiresAt: expiresAt.toISOString(),
    };
  }
  async login(ctx: Context, raw: unknown) {
    const input = parse(loginSchema, raw);
    const key = this.failureKey(ctx, "login", input.login);
    await this.checkFailures(key, "LOGIN_LOCKED");
    try {
      return await transaction(this.pool, async (db) => {
        const result = await db.query<AccountRow>(
          "SELECT * FROM auth.accounts WHERE ns IS NOT DISTINCT FROM $1 AND (username=$2 OR phone=$2 OR email=$2) FOR UPDATE",
          [ctx.ns, input.login]
        );
        const account = result.rows[0];
        const valid = await verifyPassword(
          input.password,
          account?.password_hash ?? (await this.dummyHash),
          account?.password_algorithm ?? "scrypt"
        );
        if (!(account && valid && account.active) || account.deleted_at) {
          return fail("LOGIN_INVALID", 401);
        }
        if (account.password_algorithm === "legacy-md5") {
          await db.query(
            "UPDATE auth.accounts SET password_algorithm='scrypt',password_hash=$2,updated_at=now() WHERE id=$1",
            [account.id, await hashPassword(input.password)]
          );
        }
        const refreshKey = randomBytes(32).toString("base64url");
        const id = randomUUID();
        const expiry = new Date(Date.now() + this.config.sessionTtl * 1000);
        await db.query(
          "INSERT INTO auth.sessions(id,account_id,refresh_hash,expires_at) VALUES($1,$2,$3,$4)",
          [
            id,
            account.id,
            digest(this.config.credentialSecret, refreshKey),
            expiry,
          ]
        );
        await db.query("DELETE FROM auth.failures WHERE key=$1", [key]);
        await this.audit(db, ctx, "session.created", account.id, id);
        return this.tokens(ctx, account.id, id, refreshKey, expiry);
      });
    } catch (error) {
      if (error instanceof AuthError && error.code === "LOGIN_INVALID") {
        await this.recordFailure(ctx, key, "login.failed");
      }
      throw error;
    }
  }
  /** Caller must verify OAuth with the provider before asserting this identity. */
  externalLogin(ctx: Context, raw: unknown) {
    const input = parse(externalLoginSchema, raw);
    return transaction(this.pool, async (db) => {
      const identity = [
        ctx.ns ?? "",
        input.provider,
        input.clientId,
        input.subject,
      ];
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        JSON.stringify(["external", ...identity]),
      ]);
      const found = await db.query(
        "SELECT account_id FROM auth.external_identities WHERE ns_key=$1 AND provider=$2 AND client_id=$3 AND subject=$4",
        identity
      );
      let accountId: string;
      if (found.rows[0]) {
        const account = await this.account(
          db,
          ctx,
          found.rows[0].account_id,
          true
        );
        if (!account.active) {
          return fail("LOGIN_INVALID", 401);
        }
        accountId = account.id;
      } else {
        accountId = randomUUID();
        // Generated identifier and unknowable password preserve existing account invariants.
        // Never link identities by email or by an editable provider username.
        await db.query(
          "INSERT INTO auth.accounts(id,ns,username,password_hash,password_algorithm) VALUES($1,$2,$3,$4,'scrypt')",
          [
            accountId,
            ctx.ns,
            `oauth_${accountId}`,
            await hashPassword(randomBytes(32).toString("hex")),
          ]
        );
        await db.query(
          "INSERT INTO auth.external_identities(ns_key,provider,client_id,subject,account_id) VALUES($1,$2,$3,$4,$5)",
          [...identity, accountId]
        );
        await this.audit(db, ctx, "account.created", accountId);
      }
      const refreshKey = randomBytes(32).toString("base64url");
      const sessionId = randomUUID();
      const expiry = new Date(Date.now() + this.config.sessionTtl * 1000);
      await db.query(
        "INSERT INTO auth.sessions(id,account_id,refresh_hash,expires_at) VALUES($1,$2,$3,$4)",
        [
          sessionId,
          accountId,
          digest(this.config.credentialSecret, refreshKey),
          expiry,
        ]
      );
      await this.audit(db, ctx, "session.external", accountId, sessionId);
      return this.tokens(ctx, accountId, sessionId, refreshKey, expiry);
    });
  }
  refresh(ctx: Context, raw: unknown) {
    const { refreshKey } = parse(refreshSchema, raw);
    return transaction(this.pool, async (db) => {
      const hash = digest(this.config.credentialSecret, refreshKey);
      const found = await db.query(
        "SELECT s.account_id FROM auth.sessions s JOIN auth.accounts a ON a.id=s.account_id WHERE s.refresh_hash=$1 AND a.ns IS NOT DISTINCT FROM $2",
        [hash, ctx.ns]
      );
      if (!found.rows[0]) {
        return fail("REFRESH_INVALID", 401);
      }
      const account = await db.query<AccountRow>(
        "SELECT * FROM auth.accounts WHERE id=$1 FOR UPDATE",
        [found.rows[0].account_id]
      );
      const a = account.rows[0];
      if (!a?.active || a.deleted_at) {
        return fail("REFRESH_INVALID", 401);
      }
      // Sliding expiry: AUTH_SESSION_TTL is an idle timeout, so each refresh of a
      // live session moves its expiry forward. An expired session is never revived.
      const session = (
        await db.query(
          "UPDATE auth.sessions SET expires_at=now()+$2*interval '1 second' WHERE refresh_hash=$1 AND expires_at>now() RETURNING id,expires_at",
          [hash, this.config.sessionTtl]
        )
      ).rows[0];
      if (!session) {
        return fail("REFRESH_INVALID", 401);
      }
      return this.tokens(ctx, a.id, session.id, refreshKey, session.expires_at);
    });
  }
  private async claims(ctx: Context, token: string | undefined) {
    if (!token) {
      return fail("ACCESS_TOKEN_INVALID", 401);
    }
    try {
      const { payload } = await jwtVerify(token, this.jwtKey, {
        algorithms: ["HS256"],
        issuer: "stargate-auth",
        audience: "stargate-auth",
        requiredClaims: ["exp", "iat", "sub", "sid", "ns"],
      });
      if (
        payload.ns !== ctx.ns ||
        typeof payload.sub !== "string" ||
        typeof payload.sid !== "string"
      ) {
        return fail("ACCESS_TOKEN_INVALID", 401);
      }
      return { accountId: payload.sub, sessionId: payload.sid };
    } catch {
      return fail("ACCESS_TOKEN_INVALID", 401);
    }
  }
  async logout(ctx: Context, token: string | undefined) {
    const claims = await this.claims(ctx, token);
    await transaction(this.pool, async (db) => {
      // Match lock order used by login/refresh/password changes.
      await db.query("SELECT id FROM auth.accounts WHERE id=$1 FOR UPDATE", [
        claims.accountId,
      ]);
      await db.query(
        "DELETE FROM auth.sessions WHERE id=$1 AND account_id=$2",
        [claims.sessionId, claims.accountId]
      );
      await this.audit(
        db,
        ctx,
        "session.logged_out",
        claims.accountId,
        claims.sessionId
      );
    });
  }
  async changePassword(ctx: Context, token: string | undefined, raw: unknown) {
    const claims = await this.claims(ctx, token);
    const input = parse(changePasswordSchema, raw);
    const key = this.failureKey(ctx, "password", claims.accountId);
    await this.checkFailures(key, "PASSWORD_CHANGE_LOCKED");
    try {
      await transaction(this.pool, async (db) => {
        const account = await this.account(db, ctx, claims.accountId, true);
        const session = await db.query(
          "SELECT id FROM auth.sessions WHERE id=$1 AND account_id=$2 AND expires_at>now()",
          [claims.sessionId, account.id]
        );
        if (!(account.active && session.rowCount)) {
          return fail("ACCESS_TOKEN_INVALID", 401);
        }
        if (
          !(await verifyPassword(
            input.currentPassword,
            account.password_hash,
            account.password_algorithm
          ))
        ) {
          return fail("CURRENT_PASSWORD_INVALID", 401);
        }
        if (input.newPassword === input.currentPassword) {
          return fail("PASSWORD_UNCHANGED");
        }
        await db.query(
          "UPDATE auth.accounts SET password_hash=$2,password_algorithm='scrypt',updated_at=now() WHERE id=$1",
          [account.id, await hashPassword(input.newPassword)]
        );
        await db.query(
          "DELETE FROM auth.sessions WHERE account_id=$1 AND id<>$2",
          [account.id, claims.sessionId]
        );
        await db.query("DELETE FROM auth.failures WHERE key=$1", [key]);
        await this.audit(
          db,
          ctx,
          "password.changed",
          account.id,
          claims.sessionId
        );
      });
    } catch (error) {
      if (
        error instanceof AuthError &&
        error.code === "CURRENT_PASSWORD_INVALID"
      ) {
        await this.recordFailure(ctx, key, "password.failed", claims.accountId);
      }
      throw error;
    }
  }
  async listSessions(ctx: Context, id: string) {
    await this.account(this.pool, ctx, id);
    const result = await this.pool.query(
      "SELECT id,created_at,expires_at FROM auth.sessions WHERE account_id=$1 AND expires_at>now() ORDER BY created_at,id",
      [id]
    );
    return result.rows.map((s) => ({
      id: s.id as string,
      createdAt: s.created_at.toISOString() as string,
      expiresAt: s.expires_at.toISOString() as string,
    }));
  }
  async revokeSessions(ctx: Context, id: string, sessionId?: string) {
    await transaction(this.pool, async (db) => {
      await this.account(db, ctx, id, true);
      await db.query(
        "DELETE FROM auth.sessions WHERE account_id=$1 AND ($2::text IS NULL OR id=$2)",
        [id, sessionId ?? null]
      );
      await this.audit(db, ctx, "session.revoked", id, sessionId);
    });
  }
}
