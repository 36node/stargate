import "../src/env.js";

import { createPool, transaction } from "../src/database.js";
import { parseNs } from "../src/validation.js";

const sourceUrl = process.env.AUTH_IMPORT_DATABASE_URL;
const targetUrl = process.env.AUTH_DATABASE_URL;
if (!(sourceUrl && targetUrl)) {
  throw new Error(
    "AUTH_IMPORT_DATABASE_URL and AUTH_DATABASE_URL are required"
  );
}
const source = createPool(sourceUrl);
const target = createPool(targetUrl);
try {
  const rows = (
    await source.query(
      "SELECT a.*,t.status AS tenant_status FROM public.accounts a JOIN public.tenants t ON t.id=a.tenant_id ORDER BY a.id"
    )
  ).rows;
  for (const row of rows) {
    parseNs(row.tenant_id === "default" ? null : row.tenant_id);
    if (
      row.password_algorithm !== "legacy-md5" ||
      !/^[a-zA-Z0-9]{13}[a-f0-9]{32}$/.test(row.password_hash)
    ) {
      throw new Error("Unsupported source password credential; import aborted");
    }
  }
  console.log(
    JSON.stringify({
      mode: process.argv.includes("--apply") ? "apply" : "dry-run",
      accounts: rows.length,
      disabled: rows.filter(
        (a) => a.status !== "active" || a.tenant_status !== "active"
      ).length,
      sessions: "not imported",
    })
  );
  // Validate every row and uniqueness constraint even in dry-run. No source writes.
  const dryRun = Symbol("dry-run");
  try {
    await transaction(target, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(3649528)");
      if ((await db.query("SELECT 1 FROM auth.accounts LIMIT 1")).rowCount) {
        throw new Error("Target must be empty; no accounts were overwritten");
      }
      for (const a of rows) {
        await db.query(
          `INSERT INTO auth.accounts(id,ns,username,phone,email,active,password_hash,password_algorithm,created_at,updated_at,deleted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            a.id,
            a.tenant_id === "default" ? null : a.tenant_id,
            a.username,
            a.phone,
            a.email,
            a.status === "active" && a.tenant_status === "active",
            a.password_hash,
            a.password_algorithm,
            a.created_at,
            a.updated_at,
            a.deleted_at,
          ]
        );
      }
      if (!process.argv.includes("--apply")) {
        throw dryRun;
      }
    });
  } catch (error) {
    if (error !== dryRun) {
      throw error;
    }
  }
  console.log(
    "Validated successfully. Existing sessions and API keys are not migrated."
  );
} finally {
  await Promise.all([source.end(), target.end()]);
}
