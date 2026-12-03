import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, runSeed } from "../db/seed.js";
import { processDuePaymentJobs } from "../domain/tickets/payment-poller.js";
import {
  loginCookie,
  ORG_A,
  ORG_B,
  PARTICIPANT,
  validEvent,
} from "../test-helpers.js";

const pool = createPool(loadConfig().databaseUrl);
const NOT_FOUND = {
  error: "event_not_found",
  message: "Evento não encontrado.",
};

let app: FastifyInstance;
let orgACookie: string;
let orgBCookie: string;
let participantCookie: string;

const createEvent = async (cookie = orgACookie, over: Record<string, unknown> = {}) => {
  const res = await app.inject({
    method: "POST",
    url: "/api/organizer/events",
    headers: { cookie },
    payload: validEvent({ capacity: 5, priceCents: 5000, ...over }),
  });
  return res.json() as { id: string; status: string };
};

const publishEvent = async (id: string, cookie = orgACookie) =>
  app.inject({
    method: "POST",
    url: `/api/organizer/events/${id}/publish`,
    headers: { cookie },
  });

describe("routes/organizer-event-cancel", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE",
    );
    await runSeed(pool);
    app = await buildApp({ pool });
    orgACookie = await loginCookie(app, ORG_A);
    orgBCookie = await loginCookie(app, ORG_B);
    participantCookie = await loginCookie(app, PARTICIPANT);
  });
  afterAll(() => pool.end());

  it("cancels owned published event with bodyless POST and JSON {} and transitions participant tickets", async () => {
    const e1 = await createEvent();
    await publishEvent(e1.id);

    const tConfRes = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    expect(tConfRes.statusCode).toBe(202);
    const tConfId = tConfRes.json().ticketId as string;

    // Force fast job due and confirm T_conf while leaving T_pend pending.
    await pool.query(
      "UPDATE payment_jobs SET run_at = now() - interval '1 second' WHERE ticket_id = $1",
      [tConfId],
    );
    await processDuePaymentJobs(pool);

    const tPendRes = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000003" },
    });
    expect(tPendRes.statusCode).toBe(202);
    const tPendId = tPendRes.json().ticketId as string;
    await pool.query(
      "UPDATE payment_jobs SET run_at = now() + interval '35 seconds' WHERE ticket_id = $1",
      [tPendId],
    );

    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(cancelRes.statusCode).toBe(200);
    const body = cancelRes.json();
    expect(body).toMatchObject({
      id: e1.id,
      status: "cancelled",
      availableSeats: 0,
      refundedTickets: 1,
      cancelledTickets: 1,
    });
    expect(typeof body.cancelledAt).toBe("string");

    const myTicketsRes = await app.inject({
      method: "GET",
      url: "/api/me/tickets",
      headers: { cookie: participantCookie },
    });
    expect(myTicketsRes.statusCode).toBe(200);
    const byId = new Map(
      (
        myTicketsRes.json().tickets as Array<{ ticketId: string; status: string }>
      ).map((t) => [t.ticketId, t.status]),
    );
    expect(byId.get(tConfId)).toBe("refunded");
    expect(byId.get(tPendId)).toBe("cancelled");

    const getOwned = await app.inject({
      method: "GET",
      url: `/api/organizer/events/${e1.id}`,
      headers: { cookie: orgACookie },
    });
    expect(getOwned.statusCode).toBe(200);
    expect(getOwned.json().status).toBe("cancelled");
    expect(getOwned.json().cancelledAt).toBe(body.cancelledAt);

    // Second published event cancelled with explicit JSON {} body.
    const e2 = await createEvent();
    await publishEvent(e2.id);
    const cancelJsonRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e2.id}/cancel`,
      headers: { cookie: orgACookie, "content-type": "application/json" },
      payload: "{}",
    });
    expect(cancelJsonRes.statusCode).toBe(200);
    expect(cancelJsonRes.json()).toMatchObject({
      id: e2.id,
      status: "cancelled",
      availableSeats: 0,
      refundedTickets: 0,
      cancelledTickets: 0,
    });
  });

  it("enforces post-cancellation invariants across storefront, purchase, edit, and publish routes", async () => {
    const e1 = await createEvent(orgACookie, { capacity: 5, priceCents: 5000 });
    await publishEvent(e1.id);

    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(cancelRes.statusCode).toBe(200);
    const initialCancelledAt = cancelRes.json().cancelledAt as string;

    const storefront = await app.inject({ method: "GET", url: "/api/events" });
    expect(storefront.statusCode).toBe(200);
    expect(storefront.json().events).toEqual([]);

    const buyAfter = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    expect(buyAfter.statusCode).toBe(404);
    expect(buyAfter.json().error).toBe("event_not_available");
    const ticketCount = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM tickets WHERE event_id = $1",
      [e1.id],
    );
    expect(ticketCount.rows[0]?.n).toBe(0);

    const patchPrice = await app.inject({
      method: "PATCH",
      url: `/api/organizer/events/${e1.id}`,
      headers: { cookie: orgACookie },
      payload: { priceCents: 9000 },
    });
    expect(patchPrice.statusCode).toBe(409);
    expect(patchPrice.json().error).toBe("event_cancelled");

    const patchCapacity = await app.inject({
      method: "PATCH",
      url: `/api/organizer/events/${e1.id}`,
      headers: { cookie: orgACookie },
      payload: { capacity: 10 },
    });
    expect(patchCapacity.statusCode).toBe(409);
    expect(patchCapacity.json().error).toBe("event_cancelled");

    const republish = await publishEvent(e1.id);
    expect(republish.statusCode).toBe(409);
    expect(republish.json().error).toBe("event_cancelled");

    const secondCancel = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(secondCancel.statusCode).toBe(409);
    expect(secondCancel.json().error).toBe("event_cancelled");

    const after = (
      await pool.query<{
        status: string;
        price_cents: number;
        capacity: number;
        cancelled_at: Date;
      }>(
        "SELECT status, price_cents, capacity, cancelled_at FROM events WHERE id = $1",
        [e1.id],
      )
    ).rows[0];
    expect(after?.status).toBe("cancelled");
    expect(after?.price_cents).toBe(5000);
    expect(after?.capacity).toBe(5);
    expect(after?.cancelled_at.toISOString()).toBe(initialCancelledAt);
  });

  it("rejects draft event with 409 event_not_published", async () => {
    const draft = await createEvent();
    const res = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${draft.id}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("event_not_published");

    const dbRow = (
      await pool.query<{ status: string; cancelled_at: Date | null }>(
        "SELECT status, cancelled_at FROM events WHERE id = $1",
        [draft.id],
      )
    ).rows[0];
    expect(dbRow).toEqual({ status: "draft", cancelled_at: null });
  });

  it("returns byte-identical 404 for foreign organizer and nonexistent event ID", async () => {
    const e1 = await createEvent(orgACookie, { name: "Show Secreto Org A" });
    await publishEvent(e1.id);

    const [foreignCancel, missingCancel, foreignGet] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/organizer/events/${e1.id}/cancel`,
        headers: { cookie: orgBCookie },
      }),
      app.inject({
        method: "POST",
        url: "/api/organizer/events/evt_doesnotexist/cancel",
        headers: { cookie: orgBCookie },
      }),
      app.inject({
        method: "GET",
        url: `/api/organizer/events/${e1.id}`,
        headers: { cookie: orgBCookie },
      }),
    ]);

    for (const r of [foreignCancel, missingCancel, foreignGet]) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual(NOT_FOUND);
      expect(r.body).toBe(foreignGet.body);
      expect(r.body).not.toContain("Show Secreto Org A");
    }

    const dbRow = (
      await pool.query<{ status: string }>(
        "SELECT status FROM events WHERE id = $1",
        [e1.id],
      )
    ).rows[0];
    expect(dbRow?.status).toBe("published");
  });

  it("enforces RBAC and malformed JSON handling", async () => {
    const e1 = await createEvent();
    await publishEvent(e1.id);

    const visitor = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { "content-type": "application/json" },
      payload: "{bad",
    });
    expect(visitor.statusCode).toBe(401);
    expect(visitor.json().error).toBe("unauthorized");

    const partnerKeyOnly = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: {
        "x-api-key": DEMO_PARTNER_API_KEY,
        "content-type": "application/json",
      },
      payload: "{bad",
    });
    expect(partnerKeyOnly.statusCode).toBe(401);
    expect(partnerKeyOnly.json().error).toBe("unauthorized");

    const participant = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: {
        cookie: participantCookie,
        "content-type": "application/json",
      },
      payload: "{bad",
    });
    expect(participant.statusCode).toBe(403);
    expect(participant.json().error).toBe("forbidden");

    const malformedAuth = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { cookie: orgACookie, "content-type": "application/json" },
      payload: "{bad",
    });
    expect(malformedAuth.statusCode).toBe(422);
    expect(malformedAuth.json().error).toBe("invalid_request");

    // Event is still published after all rejected attempts.
    const stillPublished = (
      await pool.query<{ status: string }>(
        "SELECT status FROM events WHERE id = $1",
        [e1.id],
      )
    ).rows[0];
    expect(stillPublished?.status).toBe("published");

    // Empty body with Content-Type: application/json succeeds with 200.
    const emptyJsonBody = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/cancel`,
      headers: { cookie: orgACookie, "content-type": "application/json" },
      payload: "",
    });
    expect(emptyJsonBody.statusCode).toBe(200);
    expect(emptyJsonBody.json().status).toBe("cancelled");
  });
});
