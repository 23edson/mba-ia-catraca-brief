import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export function getDefaultMigrationsDir(): string {
  return path.resolve(currentDir, "../../migrations");
}

export async function runMigrations(
  pool: pg.Pool,
  migrationsDir: string = getDefaultMigrationsDir(),
): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    let entries: string[];
    try {
      entries = await fs.readdir(migrationsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw err;
    }

    const sqlFiles = entries
      .filter((name) => name.endsWith(".sql"))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    if (sqlFiles.length === 0) {
      return [];
    }

    const appliedRes = await client.query<{ version: string }>(
      "SELECT version FROM schema_migrations",
    );
    const applied = new Set(appliedRes.rows.map((r) => r.version));
    const newlyApplied: string[] = [];

    for (const file of sqlFiles) {
      if (applied.has(file)) continue;
      const sql = await fs.readFile(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        newlyApplied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    return newlyApplied;
  } finally {
    client.release();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  runMigrations(pool)
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `Applied migrations: ${applied.join(", ")}`
          : "No pending migrations.",
      );
    })
    .finally(() => pool.end())
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
