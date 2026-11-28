import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCRYPT_N, sha256Hex, verifyPassword } from "../auth/crypto.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "./migrate.js";
import { createPool } from "./pool.js";
import { DEMO_PARTNER_API_KEY, DEMO_PASSWORD, runSeed } from "./seed.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);

describe("db/seed", () => {
  beforeAll(async () => {
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("seeds Organizador A, Organizador B, Participante, and Partner API key idempotently without re-hashing existing users", async () => {
    await pool.query("TRUNCATE sessions, users, partner_api_keys CASCADE");

    await runSeed(pool);

    const firstUsers = await pool.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: string;
    }>("SELECT id, name, email, password_hash, role FROM users ORDER BY id");

    expect(firstUsers.rows).toHaveLength(3);
    expect(firstUsers.rows.map((u) => [u.email, u.role])).toEqual([
      ["orga@demo.catraca", "organizer"],
      ["orgb@demo.catraca", "organizer"],
      ["participante@demo.catraca", "participant"],
    ]);

    const hashPattern = new RegExp(
      `^scrypt\\$${SCRYPT_N}\\$[0-9a-f]{32}\\$[0-9a-f]{128}$`,
    );
    const salts = new Set<string>();
    for (const row of firstUsers.rows) {
      expect(row.password_hash).toMatch(hashPattern);
      salts.add(row.password_hash.split("$")[2] ?? "");
      expect(await verifyPassword(DEMO_PASSWORD, row.password_hash)).toBe(true);
    }
    expect(salts.size).toBe(3);

    // Run seed a second time — must not error, duplicate, or re-hash existing users
    await runSeed(pool);

    const secondUsers = await pool.query<{
      id: string;
      password_hash: string;
    }>("SELECT id, password_hash FROM users ORDER BY id");
    expect(secondUsers.rows).toEqual(
      firstUsers.rows.map((u) => ({ id: u.id, password_hash: u.password_hash })),
    );

    const keys = await pool.query<{
      id: string;
      key_hash: string;
      active: boolean;
    }>("SELECT id, key_hash, active FROM partner_api_keys");
    expect(keys.rows).toEqual([
      {
        id: "key_demo_partner",
        key_hash: sha256Hex(DEMO_PARTNER_API_KEY),
        active: true,
      },
    ]);
  });
});
