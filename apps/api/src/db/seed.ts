import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { loadConfig } from "../config.js";
import { createPool } from "./pool.js";

// Seed records (organizers, participant, partner key) are added in F01.
export async function runSeed(_pool: pg.Pool): Promise<void> {}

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
