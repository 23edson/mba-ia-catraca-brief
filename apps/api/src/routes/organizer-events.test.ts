import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, runSeed } from "../db/seed.js";
import { isoInDays, loginCookie, ORG_A, ORG_B, PARTICIPANT, validEvent } from "../test-helpers.js";

const pool = createPool(loadConfig().databaseUrl);
const NOT_FOUND = { error: "event_not_found", message: "Evento não encontrado." };

let app: FastifyInstance;
let a: string;
let b: string;

const call = (method: "GET" | "POST" | "PATCH", url: string, cookie?: string, payload?: unknown) =>
  app.inject({ method, url, headers: cookie ? { cookie } : {}, payload: payload as object });
const create = async (cookie = a, over = {}) =>
  (await call("POST", "/api/organizer/events", cookie, validEvent(over))).json();
const row = async (id: string) =>
  (await pool.query("SELECT * FROM events WHERE id = $1", [id])).rows[0];
const count = async () => (await pool.query("SELECT count(*)::int AS n FROM events")).rows[0].n;

describe("routes/organizer-events", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
    app = await buildApp({ pool });
    a = await loginCookie(app, ORG_A);
    b = await loginCookie(app, ORG_B);
  });
  afterAll(() => pool.end());

  it("creates draft event owned by session organizer, ignoring hostile fields", async () => {
    const res = await call("POST", "/api/organizer/events", a, {
      ...validEvent(),
      status: "published",
      organizerId: "usr_orgb",
      id: "evt_chosen",
    });
    expect(res.statusCode).toBe(201);
    const ev = res.json();
    expect(ev.status).toBe("draft");
    expect(ev.id).toMatch(/^evt_/);
    expect(ev.id).not.toBe("evt_chosen");
    expect(ev.cancelledAt).toBeNull();
    expect((await row(ev.id)).organizer_id).toBe("usr_orga");
    const pub = await call("GET", "/api/events");
    expect(pub.json().events).toEqual([]);
  });

  it.each([
    ["past date", { startsAt: isoInDays(-1) }],
    ["bad ISO", { startsAt: "amanhã" }],
    ["capacity 0", { capacity: 0 }],
    ["capacity -1", { capacity: -1 }],
    ["capacity 1.5", { capacity: 1.5 }],
    ["capacity string", { capacity: "5" }],
    ["capacity 1e7", { capacity: 10_000_000 }],
    ["price 0", { priceCents: 0 }],
    ["price -100", { priceCents: -100 }],
    ["price 1.5", { priceCents: 1.5 }],
    ["blank name", { name: "   " }],
    ["empty location", { location: "" }],
    ["missing name", { name: undefined }],
  ])("rejects invalid create: %s", async (_l, over) => {
    const res = await call("POST", "/api/organizer/events", a, validEvent(over));
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("invalid_request");
    expect(res.json().message).toBeTruthy();
    expect(await count()).toBe(0);
  });

  it("rejects malformed JSON body with 422", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { cookie: a, "content-type": "application/json" },
      payload: "{bad",
    });
    expect(res.statusCode).toBe(422);
    expect(await count()).toBe(0);
  });

  it("lists only own events", async () => {
    const e1 = await create(a);
    const e2 = await create(b);
    const la = (await call("GET", "/api/organizer/events", a)).json().events;
    const lb = (await call("GET", "/api/organizer/events", b)).json().events;
    expect(la.map((e: { id: string }) => e.id)).toEqual([e1.id]);
    expect(lb.map((e: { id: string }) => e.id)).toEqual([e2.id]);
  });

  it("get returns own event; foreign and unknown ids 404 byte-identically on every id route", async () => {
    const e1 = await create(a);
    const own = await call("GET", `/api/organizer/events/${e1.id}`, a);
    expect(own.json()).toEqual(e1);
    const before = await row(e1.id);
    const responses = await Promise.all([
      call("GET", `/api/organizer/events/${e1.id}`, b),
      call("PATCH", `/api/organizer/events/${e1.id}`, b, { priceCents: 1 }),
      call("POST", `/api/organizer/events/${e1.id}/publish`, b),
      call("GET", "/api/organizer/events/evt_doesnotexist", b),
    ]);
    for (const r of responses) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual(NOT_FOUND);
      expect(r.body).toBe(responses[0]?.body);
    }
    expect(await row(e1.id)).toEqual(before);
  });

  it("publish makes event public; is idempotent", async () => {
    const e1 = await create();
    const first = await call("POST", `/api/organizer/events/${e1.id}/publish`, a);
    expect(first.statusCode).toBe(200);
    expect(first.json().status).toBe("published");
    const pub = (await call("GET", "/api/events")).json().events;
    expect(pub).toEqual([
      { id: e1.id, name: e1.name, startsAt: e1.startsAt, location: e1.location, priceCents: e1.priceCents },
    ]);
    const second = await call("POST", `/api/organizer/events/${e1.id}/publish`, a);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
  });

  it("publish rejects stale draft (422) and cancelled (409)", async () => {
    const e1 = await create();
    await pool.query("UPDATE events SET starts_at = now() - interval '1 day' WHERE id = $1", [e1.id]);
    const stale = await call("POST", `/api/organizer/events/${e1.id}/publish`, a);
    expect(stale.statusCode).toBe(422);
    expect(stale.json().error).toBe("invalid_request");
    expect((await row(e1.id)).status).toBe("draft");

    await pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [e1.id]);
    const cancelled = await call("POST", `/api/organizer/events/${e1.id}/publish`, a);
    expect(cancelled.statusCode).toBe(409);
    expect(cancelled.json().error).toBe("event_cancelled");
    expect((await row(e1.id)).status).toBe("cancelled");
  });

  it("edit updates name/startsAt/location/price and strips capacity", async () => {
    const e1 = await create();
    await call("POST", `/api/organizer/events/${e1.id}/publish`, a);
    const startsAt = isoInDays(14);
    const res = await call("PATCH", `/api/organizer/events/${e1.id}`, a, {
      name: "Show E1 v2",
      startsAt,
      location: "Novo local",
      priceCents: 5990,
      capacity: 999,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "Show E1 v2", startsAt, location: "Novo local", priceCents: 5990, capacity: 50 });
    const pub = (await call("GET", "/api/events")).json().events[0];
    expect(pub.priceCents).toBe(5990);
    expect((await call("GET", `/api/organizer/events/${e1.id}`, a)).json().priceCents).toBe(5990);
  });

  it.each([
    ["past date", { startsAt: isoInDays(-1) }],
    ["price 0", { priceCents: 0 }],
    ["price -1", { priceCents: -1 }],
    ["price 1.5", { priceCents: 1.5 }],
    ["blank name", { name: "  " }],
    ["empty location", { location: "" }],
    ["empty body", {}],
    ["only capacity", { capacity: 5 }],
  ])("rejects invalid edit: %s", async (_l, payload) => {
    const e1 = await create();
    const before = await row(e1.id);
    const res = await call("PATCH", `/api/organizer/events/${e1.id}`, a, payload);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("invalid_request");
    expect(await row(e1.id)).toEqual(before);
  });

  it("cancelled event is rejected by edit (409)", async () => {
    const e1 = await create();
    await pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [e1.id]);
    const before = await row(e1.id);
    const res = await call("PATCH", `/api/organizer/events/${e1.id}`, a, { priceCents: 7000 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("event_cancelled");
    expect(await row(e1.id)).toEqual(before);
  });

  it("rbac on all organizer event routes", async () => {
    const e1 = await create();
    const calls = (cookie?: string, headers: Record<string, string> = {}) =>
      Promise.all(
        [
          ["GET", "/api/organizer/events"],
          ["POST", "/api/organizer/events", validEvent()],
          ["GET", `/api/organizer/events/${e1.id}`],
          ["PATCH", `/api/organizer/events/${e1.id}`, { priceCents: 123 }],
          ["POST", `/api/organizer/events/${e1.id}/publish`],
        ].map(([method, url, payload]) =>
          app.inject({
            method: method as "GET",
            url: url as string,
            headers: { ...(cookie ? { cookie } : {}), ...headers },
            payload: payload as object,
          }),
        ),
      );
    const p = await loginCookie(app, PARTICIPANT);
    const total = await count();
    for (const r of await calls()) expect(r.statusCode).toBe(401);
    for (const r of await calls(undefined, { "x-api-key": DEMO_PARTNER_API_KEY })) expect(r.statusCode).toBe(401);
    for (const r of await calls(p)) {
      expect(r.statusCode).toBe(403);
      expect(r.body).not.toContain(e1.id);
    }
    expect(await count()).toBe(total);
    expect((await row(e1.id)).price_cents).toBe(4990);
    for (const r of await calls(a)) expect(r.statusCode).toBeLessThan(300);
  });

  it("edit/publish never overwrite a concurrent cancel", async () => {
    for (let i = 0; i < 20; i++) {
      const e = await create();
      const results = await Promise.all([
        pool.query("UPDATE events SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [e.id]),
        call("PATCH", `/api/organizer/events/${e.id}`, a, { priceCents: 777 }),
        call("POST", `/api/organizer/events/${e.id}/publish`, a),
      ]);
      for (const r of results.slice(1) as Awaited<ReturnType<typeof call>>[]) {
        expect(r.statusCode).not.toBe(500);
      }
      expect((await row(e.id)).status).toBe("cancelled");
    }
  });
});
