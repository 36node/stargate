import "./env.js";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

import { createPool, transaction } from "./database.js";

const url = process.env.AUTH_DATABASE_URL;
if (!url) {
  throw new Error("AUTH_DATABASE_URL is required");
}
const pool = createPool(url);
try {
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(3649528)");
    await db.query("CREATE SCHEMA IF NOT EXISTS auth");
    await db.query(
      "CREATE TABLE IF NOT EXISTS auth.migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
    );
    // Bundled runtime keeps SQL in dist; tsx uses the source migrations.
    const bundledDir = new URL("./migrations/", import.meta.url);
    const dir = existsSync(bundledDir)
      ? bundledDir
      : new URL("../migrations/", import.meta.url);
    for (const name of (await readdir(dir))
      .filter((v) => v.endsWith(".sql"))
      .sort()) {
      if (
        (await db.query("SELECT 1 FROM auth.migrations WHERE name=$1", [name]))
          .rowCount
      ) {
        continue;
      }
      await db.query(await readFile(new URL(name, dir), "utf8"));
      await db.query("INSERT INTO auth.migrations(name) VALUES($1)", [name]);
      console.log(`Applied ${name}`);
    }
  });
} finally {
  await pool.end();
}
