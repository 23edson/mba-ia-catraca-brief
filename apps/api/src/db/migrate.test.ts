import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDefaultMigrationsDir, runMigrations } from "./migrate.js";

function getTestDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const dbPort = process.env.DB_PORT ?? "54329";
  return `postgres://catraca:catraca@127.0.0.1:${dbPort}/catraca_test`;
}

describe("runMigrations", () => {
  let adminPool: pg.Pool;
  let scopedPool: pg.Pool;
  let schemaName: string;
  let tempDir: string;

  beforeEach(async () => {
    schemaName = `mig_test_${crypto.randomBytes(6).toString("hex")}`;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "catraca-mig-"));
    const dbUrl = getTestDatabaseUrl();

    adminPool = new pg.Pool({ connectionString: dbUrl, max: 2 });
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);

    scopedPool = new pg.Pool({
      connectionString: dbUrl,
      max: 2,
      options: `-c search_path=${schemaName}`,
    });
  });

  afterEach(async () => {
    await scopedPool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await adminPool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("applies SQL migrations in lexical order and is idempotent", async () => {
    await fs.writeFile(
      path.join(tempDir, "002_insert_row.sql"),
      "INSERT INTO sample_items (label) VALUES ('second');",
    );
    await fs.writeFile(
      path.join(tempDir, "001_create_table.sql"),
      "CREATE TABLE sample_items (id SERIAL PRIMARY KEY, label TEXT NOT NULL);",
    );

    const first = await runMigrations(scopedPool, tempDir);
    expect(first).toEqual(["001_create_table.sql", "002_insert_row.sql"]);

    const second = await runMigrations(scopedPool, tempDir);
    expect(second).toEqual([]);

    const versions = await scopedPool.query<{ version: string }>(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    expect(versions.rows.map((r) => r.version)).toEqual([
      "001_create_table.sql",
      "002_insert_row.sql",
    ]);

    const items = await scopedPool.query<{ label: string }>(
      "SELECT label FROM sample_items",
    );
    expect(items.rows).toEqual([{ label: "second" }]);
  });

  it("rolls back failed migration without recording version", async () => {
    await fs.writeFile(
      path.join(tempDir, "001_valid.sql"),
      "CREATE TABLE ok_table (id INT);",
    );
    await fs.writeFile(
      path.join(tempDir, "002_broken.sql"),
      "CREATE TABLE partial_table (id INT); INVALID SQL SYNTAX HERE;",
    );

    await expect(runMigrations(scopedPool, tempDir)).rejects.toThrow();

    const versions = await scopedPool.query<{ version: string }>(
      "SELECT version FROM schema_migrations ORDER BY version",
    );
    expect(versions.rows.map((r) => r.version)).toEqual(["001_valid.sql"]);

    const tables = await scopedPool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename = 'partial_table'",
      [schemaName],
    );
    expect(tables.rows).toEqual([]);
  });

  it("resolves default migrations directory relative to package regardless of cwd", () => {
    const prevCwd = process.cwd();
    try {
      process.chdir(os.tmpdir());
      const resolved = getDefaultMigrationsDir();
      expect(resolved.endsWith(path.join("apps", "api", "migrations"))).toBe(
        true,
      );
    } finally {
      process.chdir(prevCwd);
    }
  });
});
