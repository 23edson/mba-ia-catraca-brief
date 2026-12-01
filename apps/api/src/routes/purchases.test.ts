import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, runSeed } from "../db/seed.js";
import { loginCookie, ORG_A, PARTICIPANT, validEvent } from "../test-helpers.js";

const pool = createPool(loadConfig().databaseUrl);

let app: FastifyInstance;
let orgCookie: string;
let partCookie: string;

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const token = (first ?? "").split(";")[0]?.replace(`${SESSION_COOKIE_NAME}=`, "");
  return `${SESSION_COOKIE_NAME}=${token}`;
}

async function createPublishedEvent(over: Record<string, unknown> = {}): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/api/organizer/events",
    headers: { cookie: orgCookie },
    payload: validEvent({ capacity: 2, priceCents: 10_000, ...over }),
  });
  const id = created.json().id as string;
  await app.inject({
    method: "POST",
    url: `/api/organizer/events/${id}/publish`,
    headers: { cookie: orgCookie },
  });
  return id;
}

describe("routes/purchases and my-tickets", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
    app = await buildApp({ pool });
    orgCookie = await loginCookie(app, ORG_A);
    partCookie = await loginCookie(app, PARTICIPANT);
  });
  afterAll(() => pool.end());

  it("returns 202 pending immediately and decrements availableSeats", async () => {
    const eventId = await createPublishedEvent({ capacity: 2, priceCents: 10_000 });
    const startedAt = Date.now();
    const res = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/purchases`,
      headers: { cookie: partCookie },
      payload: { cardNumber: "4000000000000003" },
    });
    expect(res.statusCode).toBe(202);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(res.json()).toMatchObject({
      eventId,
      priceCents: 10_000,
      status: "pending",
    });
    expect(res.json().ticketId).toMatch(/^tkt_/);
    expect(res.json().code).toMatch(/^[2-9A-HJ-NP-Y]{8}$/);

    const list = await app.inject({ method: "GET", url: "/api/events" });
    expect(list.json().events[0].availableSeats).toBe(1);
  });

  it("rejects invalid card numbers and malformed JSON with 422 before creating any row", async () => {
    const eventId = await createPublishedEvent();
    const invalidPayloads: unknown[] = [
      { cardNumber: "123" },
      { cardNumber: "400000000000000a" },
      { cardNumber: "4000 0000 0000 0001" },
      { cardNumber: 4000000000000001 },
      {},
    ];
    for (const payload of invalidPayloads) {
      const res = await app.inject({
        method: "POST",
        url: `/api/events/${eventId}/purchases`,
        headers: { cookie: partCookie },
        payload: payload as object,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe("invalid_request");
    }

    const malformed = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/purchases`,
      headers: { cookie: partCookie, "content-type": "application/json" },
      payload: "{bad",
    });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json().error).toBe("invalid_request");

    expect((await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")).rows[0]?.n).toBe(0);
    expect((await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs")).rows[0]?.n).toBe(0);
  });

  it("returns 404 event_not_available for draft, cancelled, and unknown events", async () => {
    const draftRes = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { cookie: orgCookie },
      payload: validEvent(),
    });
    const draftId = draftRes.json().id as string;
    const cancelledId = await createPublishedEvent();
    await pool.query("UPDATE events SET status = 'cancelled', cancelled_at = now() WHERE id = $1", [
      cancelledId,
    ]);

    for (const id of [draftId, cancelledId, "evt_missing"]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/events/${id}/purchases`,
        headers: { cookie: partCookie },
        payload: { cardNumber: "4000000000000001" },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe("event_not_available");
    }
    expect((await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")).rows[0]?.n).toBe(0);
  });

  it("enforces participant-only auth and blocks logged-out sessions", async () => {
    const eventId = await createPublishedEvent();

    const reg = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { name: "Ana", email: "ana@example.com", password: "password123" },
    });
    const anaCookie = extractCookie(reg.headers["set-cookie"]);
    await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: anaCookie },
    });

    for (const headers of [
      {},
      { "x-api-key": DEMO_PARTNER_API_KEY },
      { cookie: anaCookie },
    ] as Record<string, string>[]) {
      const buy = await app.inject({
        method: "POST",
        url: `/api/events/${eventId}/purchases`,
        headers,
        payload: { cardNumber: "4000000000000001" },
      });
      const list = await app.inject({
        method: "GET",
        url: "/api/me/tickets",
        headers,
      });
      expect(buy.statusCode).toBe(401);
      expect(list.statusCode).toBe(401);
    }

    const orgBuy = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/purchases`,
      headers: { cookie: orgCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    const orgList = await app.inject({
      method: "GET",
      url: "/api/me/tickets",
      headers: { cookie: orgCookie },
    });
    expect(orgBuy.statusCode).toBe(403);
    expect(orgList.statusCode).toBe(403);
  });

  it("returns only the authenticated participant's tickets on GET /api/me/tickets", async () => {
    const eventId = await createPublishedEvent({ name: "Show E1", capacity: 5, priceCents: 10_000 });

    const reg = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { name: "Ana", email: "ana@example.com", password: "password123" },
    });
    const anaCookie = extractCookie(reg.headers["set-cookie"]);

    const demoTicket = (
      await app.inject({
        method: "POST",
        url: `/api/events/${eventId}/purchases`,
        headers: { cookie: partCookie },
        payload: { cardNumber: "4000000000000001" },
      })
    ).json();

    const anaTicket = (
      await app.inject({
        method: "POST",
        url: `/api/events/${eventId}/purchases`,
        headers: { cookie: anaCookie },
        payload: { cardNumber: "4000000000000001" },
      })
    ).json();

    await pool.query(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
       VALUES ('tkt_partner', $1, NULL, 'partner@example.com', 'PRTN0001', 10000, 'confirmed')`,
      [eventId],
    );

    const anaRes = await app.inject({
      method: "GET",
      url: "/api/me/tickets",
      headers: { cookie: anaCookie },
    });
    expect(anaRes.statusCode).toBe(200);
    expect(anaRes.json().tickets).toHaveLength(1);
    expect(anaRes.json().tickets[0]).toMatchObject({
      ticketId: anaTicket.ticketId,
      code: anaTicket.code,
      eventId,
      eventName: "Show E1",
      priceCents: 10_000,
      status: "pending",
    });

    const demoRes = await app.inject({
      method: "GET",
      url: "/api/me/tickets",
      headers: { cookie: partCookie },
    });
    expect(demoRes.statusCode).toBe(200);
    expect(demoRes.json().tickets.map((t: { ticketId: string }) => t.ticketId)).toEqual([
      demoTicket.ticketId,
    ]);
  });

  it("handles 30 concurrent HTTP purchases on 5-seat events across 2 rounds with 5x 202 and 25x 409", async () => {
    for (let round = 1; round <= 2; round += 1) {
      const eventId = await createPublishedEvent({
        name: `Burst Round ${round}`,
        capacity: 5,
        priceCents: 1000,
      });

      const responses = await Promise.all(
        Array.from({ length: 30 }, () =>
          app.inject({
            method: "POST",
            url: `/api/events/${eventId}/purchases`,
            headers: { cookie: partCookie },
            payload: { cardNumber: "4000000000000001" },
          }),
        ),
      );

      const ok202 = responses.filter((r) => r.statusCode === 202);
      const conflict409 = responses.filter(
        (r) => r.statusCode === 409 && r.json().error === "sold_out",
      );
      expect(ok202).toHaveLength(5);
      expect(conflict409).toHaveLength(25);

      const extra = await app.inject({
        method: "POST",
        url: `/api/events/${eventId}/purchases`,
        headers: { cookie: partCookie },
        payload: { cardNumber: "4000000000000001" },
      });
      expect(extra.statusCode).toBe(409);
      expect(extra.json().error).toBe("sold_out");
    }

    const storefront = (await app.inject({ method: "GET", url: "/api/events" })).json().events as Array<{
      availableSeats: number;
    }>;
    expect(storefront.every((e) => e.availableSeats === 0)).toBe(true);
  });
});
