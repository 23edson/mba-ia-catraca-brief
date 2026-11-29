import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { runMigrations } from "../../db/migrate.js";
import { createPool } from "../../db/pool.js";
import { runSeed } from "../../db/seed.js";
import { findOwnedEvent } from "./owned-event.js";

const pool = createPool(loadConfig().databaseUrl);

const insert = (over: Record<string, unknown> = {}) => {
  const e = {
    id: "evt_t1",
    organizer_id: "usr_orga",
    status: "draft",
    capacity: 5,
    price_cents: 100,
    ...over,
  };
  return pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status, cancelled_at)
     VALUES ($1, $2, 'N', now() + interval '1 day', 'L', $3, $4, $5, $6)`,
    [e.id, e.organizer_id, e.capacity, e.price_cents, e.status, e.cancelled_at ?? null],
  );
};

describe("domain/events/owned-event", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  it("returns owned event", async () => {
    await insert();
    const row = await findOwnedEvent(pool, "evt_t1", "usr_orga");
    expect(row?.id).toBe("evt_t1");
  });

  it("returns null for foreign and missing ids identically", async () => {
    await insert();
    expect(await findOwnedEvent(pool, "evt_t1", "usr_orgb")).toBeNull();
    expect(await findOwnedEvent(pool, "evt_doesnotexist", "usr_orga")).toBeNull();
  });

  it("schema rejects invalid rows", async () => {
    await expect(insert({ status: "bogus" })).rejects.toMatchObject({ code: "23514" });
    await expect(insert({ capacity: 0 })).rejects.toMatchObject({ code: "23514" });
    await expect(insert({ price_cents: 0 })).rejects.toMatchObject({ code: "23514" });
    await expect(insert({ organizer_id: "usr_nope" })).rejects.toMatchObject({ code: "23503" });
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM events");
    expect(rows[0].n).toBe(0);
  });

  it("schema accepts cancelled status", async () => {
    await insert({ status: "cancelled", cancelled_at: new Date() });
    const { rows } = await pool.query("SELECT status FROM events");
    expect(rows[0].status).toBe("cancelled");
  });
});
