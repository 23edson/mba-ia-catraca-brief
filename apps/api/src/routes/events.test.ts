import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { runSeed } from "../db/seed.js";
import { isoInDays, loginCookie, ORG_A } from "../test-helpers.js";

const pool = createPool(loadConfig().databaseUrl);

describe("routes/events (storefront)", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  const seedEvent = (id: string, status: string, days: number) =>
    pool.query(
      `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status)
       VALUES ($1, 'usr_orga', $1, $2, 'L', 5, 4990, $3)`,
      [id, isoInDays(days), status],
    );

  it("empty list", async () => {
    const app = await buildApp({ pool });
    const res = await app.inject({ method: "GET", url: "/api/events" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ events: [] });
  });

  it("lists only published events ordered by startsAt with exact keys", async () => {
    await seedEvent("evt_draft", "draft", 1);
    await seedEvent("evt_late", "published", 9);
    await seedEvent("evt_soon", "published", 3);
    await seedEvent("evt_cancelled", "cancelled", 2);
    const app = await buildApp({ pool });
    const res = await app.inject({ method: "GET", url: "/api/events" });
    const { events } = res.json();
    expect(events.map((e: { id: string }) => e.id)).toEqual(["evt_soon", "evt_late"]);
    expect(Object.keys(events[0]).sort()).toEqual([
      "availableSeats",
      "id",
      "location",
      "name",
      "priceCents",
      "startsAt",
    ]);
    expect(events[0].availableSeats).toBe(5);
  });

  it("computes availableSeats counting pending and confirmed only", async () => {
    await seedEvent("evt_seats", "published", 3);
    await pool.query("UPDATE events SET capacity = 3 WHERE id = 'evt_seats'");
    await pool.query(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status) VALUES
       ('tkt_1', 'evt_seats', 'usr_participant', 'participante@demo.catraca', 'SEAT0001', 4990, 'pending'),
       ('tkt_2', 'evt_seats', 'usr_participant', 'participante@demo.catraca', 'SEAT0002', 4990, 'confirmed'),
       ('tkt_3', 'evt_seats', 'usr_participant', 'participante@demo.catraca', 'SEAT0003', 4990, 'declined')`,
    );
    const app = await buildApp({ pool });
    const res = await app.inject({ method: "GET", url: "/api/events" });
    expect(res.statusCode).toBe(200);
    expect(res.json().events[0].availableSeats).toBe(1);
  });

  it("ignores cookies and api keys", async () => {
    await seedEvent("evt_soon", "published", 3);
    const app = await buildApp({ pool });
    const cookie = await loginCookie(app, ORG_A);
    const anon = await app.inject({ method: "GET", url: "/api/events" });
    const authed = await app.inject({
      method: "GET",
      url: "/api/events",
      headers: { cookie, "x-api-key": "demo-catraca-partner-key" },
    });
    expect(authed.body).toBe(anon.body);
  });
});
