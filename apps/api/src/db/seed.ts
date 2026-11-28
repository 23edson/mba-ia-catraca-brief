import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { hashPassword, sha256Hex } from "../auth/crypto.js";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";

export const DEMO_PASSWORD = "catraca123";
export const DEMO_PARTNER_API_KEY = "demo-catraca-partner-key";

export const SEED_USERS = [
  {
    id: "usr_orga",
    name: "Organizador A",
    email: "orga@demo.catraca",
    role: "organizer" as const,
  },
  {
    id: "usr_orgb",
    name: "Organizador B",
    email: "orgb@demo.catraca",
    role: "organizer" as const,
  },
  {
    id: "usr_participant",
    name: "Participante Demo",
    email: "participante@demo.catraca",
    role: "participant" as const,
  },
];

export async function runSeed(pool: pg.Pool): Promise<void> {
  for (const user of SEED_USERS) {
    // Skip scrypt work when the seeded account already exists.
    const existing = await pool.query(
      "SELECT 1 FROM users WHERE id = $1 OR lower(email) = lower($2) LIMIT 1",
      [user.id, user.email],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      continue;
    }

    const passwordHash = await hashPassword(DEMO_PASSWORD);
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [user.id, user.name, user.email, passwordHash, user.role],
    );
  }

  const keyHash = sha256Hex(DEMO_PARTNER_API_KEY);
  await pool.query(
    `INSERT INTO partner_api_keys (id, key_hash, label, active)
     VALUES ($1, $2, $3, true)
     ON CONFLICT DO NOTHING`,
    ["key_demo_partner", keyHash, "Parceiro Demo"],
  );
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  runSeed(pool)
    .then(() => {
      console.log("Seed completed.");
    })
    .finally(() => pool.end())
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
