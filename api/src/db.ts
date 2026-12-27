import pg from "pg";
import { readFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('concert-schema-migrations'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const directory = resolve(process.cwd(), "migrations");
    const migrations = readdirSync(directory)
      .filter(name => /^\d+_.+\.sql$/.test(name))
      .sort();

    for (const name of migrations) {
      const applied = await client.query("SELECT 1 FROM schema_migrations WHERE name=$1", [name]);
      if (applied.rowCount) continue;
      const sql = await readFile(resolve(directory, name), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext('concert-schema-migrations'))");
    } finally {
      client.release();
    }
  }
}
