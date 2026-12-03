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

let app: FastifyInstance;
let orgACookie: string;
let orgBCookie: string;
let participantCookie: string;

const createEvent = async (cookie = orgACookie, over: Record<string, unknown> = {}) => {
  const res = await app.inject({
    method: "POST",
    url: "/api/organizer/events",
    headers: { cookie },
    payload: validEvent({ capacity: 5, priceCents: 10000, ...over }),
  });
  return res.json() as { id: string; status: string };
};

const publishEvent = async (id: string, cookie = orgACookie) =>
  app.inject({
    method: "POST",
    url: `/api/organizer/events/${id}/publish`,
    headers: { cookie },
  });

const settleTicket = async (ticketId: string) => {
  await pool.query(
    "UPDATE payment_jobs SET run_at = now() - interval '1 second' WHERE ticket_id = $1",
    [ticketId],
  );
  await processDuePaymentJobs(pool);
};

describe("routes/organizer-event-checkin", () => {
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

  it("admits storefront and partner tickets, flips Partner checkedIn, and enforces R10 statuses", async () => {
    const e1 = await createEvent(orgACookie, { capacity: 5, priceCents: 10000 });
    await publishEvent(e1.id);
    const e2 = await createEvent(orgBCookie, { capacity: 5, priceCents: 10000 });
    await publishEvent(e2.id, orgBCookie);

    // Storefront confirmed C1
    const sfConf = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    const t1 = sfConf.json() as { ticketId: string; code: string };
    await settleTicket(t1.ticketId);

    // Storefront pending T_pend
    const sfPend = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000003" },
    });
    const tPend = sfPend.json() as { ticketId: string; code: string };

    // Partner declined T2 / C2
    const ptDecl = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "p2@example.com", cardNumber: "4000000000000002" },
    });
    const t2 = ptDecl.json() as { ticketId: string; code: string };
    await settleTicket(t2.ticketId);

    // Partner confirmed T3
    const ptConf = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "p3@example.com", cardNumber: "4000000000000001" },
    });
    const t3 = ptConf.json() as { ticketId: string; code: string };
    await settleTicket(t3.ticketId);

    // Partner confirmed C3 on E2
    const e2Conf = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e2.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "e2@example.com", cardNumber: "4000000000000001" },
    });
    const c3 = e2Conf.json() as { ticketId: string; code: string };
    await settleTicket(c3.ticketId);

    // Empty / whitespace code -> 422
    const emptyRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: "   " },
    });
    expect(emptyRes.statusCode).toBe(422);

    // Unknown and foreign-event codes -> 404
    const unknownRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: "ZZZZZZZZ" },
    });
    expect(unknownRes.statusCode).toBe(404);
    expect(unknownRes.json()).toEqual({
      error: "ticket_invalid",
      message: "Ingresso inválido para este evento",
    });

    const otherEventRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: c3.code },
    });
    expect(otherEventRes.statusCode).toBe(404);
    expect(otherEventRes.json().message).toBe("Ingresso inválido para este evento");

    // Non-confirmed (declined & pending) -> 409
    for (const badCode of [t2.code, tPend.code]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/organizer/events/${e1.id}/check-in`,
        headers: { cookie: orgACookie },
        payload: { code: badCode },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error: "ticket_not_confirmed",
        message: "Ingresso não confirmado",
      });
    }

    // Valid C1 (with whitespace + lowercase) -> 200
    const okC1 = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: `  ${t1.code.toLowerCase()}  ` },
    });
    expect(okC1.statusCode).toBe(200);
    expect(okC1.json()).toMatchObject({
      admitted: true,
      code: t1.code,
      message: "Entrada liberada",
    });

    // Repeat C1 -> 409 already used
    const dupC1 = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: t1.code },
    });
    expect(dupC1.statusCode).toBe(409);
    expect(dupC1.json()).toEqual({
      error: "ticket_already_used",
      message: "Ingresso já utilizado",
    });

    // Valid Partner T3 -> 200 and flips checkedIn on Partner API
    const partnerBefore = await app.inject({
      method: "GET",
      url: `/api/partner/tickets/${t3.ticketId}`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
    });
    expect(partnerBefore.json().checkedIn).toBe(false);

    const okT3 = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: t3.code },
    });
    expect(okT3.statusCode).toBe(200);
    expect(okT3.json().message).toBe("Entrada liberada");

    const partnerAfter = await app.inject({
      method: "GET",
      url: `/api/partner/tickets/${t3.ticketId}`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
    });
    expect(partnerAfter.json().checkedIn).toBe(true);
  });

  it("computes R12 dashboard with mixed channels, historical prices, and cancelled state", async () => {
    const e1 = await createEvent(orgACookie, { capacity: 5, priceCents: 10000 });
    await publishEvent(e1.id);

    // T1 storefront confirmed @ 10000
    const r1 = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    await settleTicket(r1.json().ticketId as string);

    // T2 partner declined @ 10000
    const r2 = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "t2@example.com", cardNumber: "4000000000000002" },
    });
    await settleTicket(r2.json().ticketId as string);

    // T3 partner confirmed @ 10000
    const r3 = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "t3@example.com", cardNumber: "4000000000000001" },
    });
    await settleTicket(r3.json().ticketId as string);

    // Update price to 15000 and capacity to 3
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/organizer/events/${e1.id}`,
      headers: { cookie: orgACookie },
      payload: { priceCents: 15000, capacity: 3 },
    });
    expect(patchRes.statusCode).toBe(200);

    // T4 partner confirmed @ 15000
    const r4 = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "t4@example.com", cardNumber: "4000000000000001" },
    });
    await settleTicket(r4.json().ticketId as string);

    const dashBeforeCheckin = await app.inject({
      method: "GET",
      url: `/api/organizer/events/${e1.id}/dashboard`,
      headers: { cookie: orgACookie },
    });
    expect(dashBeforeCheckin.statusCode).toBe(200);
    expect(dashBeforeCheckin.json()).toEqual({
      eventId: e1.id,
      eventStatus: "published",
      confirmedCount: 3,
      pendingCount: 0,
      checkedInCount: 0,
      availableSeats: 0,
      revenueCents: 35000,
      refundedCount: 0,
    });

    // Check in T1 -> checkedInCount becomes 1, confirmedCount stays 3
    await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: r1.json().code },
    });
    const dashAfterCheckin = await app.inject({
      method: "GET",
      url: `/api/organizer/events/${e1.id}/dashboard`,
      headers: { cookie: orgACookie },
    });
    expect(dashAfterCheckin.json().checkedInCount).toBe(1);
    expect(dashAfterCheckin.json().confirmedCount).toBe(3);

    // Cancel E3 with 1 confirmed (T6) and 1 pending (T5)
    const e3 = await createEvent(orgACookie, { capacity: 5, priceCents: 10000 });
    await publishEvent(e3.id);

    const r6 = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e3.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "t6@example.com", cardNumber: "4000000000000001" },
    });
    const t6 = r6.json() as { ticketId: string; code: string };
    await settleTicket(t6.ticketId);

    await app.inject({
      method: "POST",
      url: `/api/partner/events/${e3.id}/purchases`,
      headers: { "x-api-key": DEMO_PARTNER_API_KEY },
      payload: { buyerEmail: "t5@example.com", cardNumber: "4000000000000003" },
    });

    const cancelRes = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e3.id}/cancel`,
      headers: { cookie: orgACookie },
    });
    expect(cancelRes.statusCode).toBe(200);

    const dashE3 = await app.inject({
      method: "GET",
      url: `/api/organizer/events/${e3.id}/dashboard`,
      headers: { cookie: orgACookie },
    });
    expect(dashE3.statusCode).toBe(200);
    expect(dashE3.json()).toEqual({
      eventId: e3.id,
      eventStatus: "cancelled",
      confirmedCount: 0,
      pendingCount: 0,
      checkedInCount: 0,
      availableSeats: 0,
      revenueCents: 0,
      refundedCount: 1,
    });

    // Check-in for C6 on cancelled E3 -> Evento cancelado, while unknown code -> Ingresso inválido
    const c6Res = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e3.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: t6.code },
    });
    expect(c6Res.statusCode).toBe(409);
    expect(c6Res.json().message).toBe("Evento cancelado");

    const unkE3Res = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e3.id}/check-in`,
      headers: { cookie: orgACookie },
      payload: { code: "ZZZZZZZZ" },
    });
    expect(unkE3Res.statusCode).toBe(404);
    expect(unkE3Res.json().message).toBe("Ingresso inválido para este evento");
  });

  it("enforces RBAC (401/403) and organizer isolation (404) without leakage and serializes concurrent check-in", async () => {
    const e1 = await createEvent(orgACookie, { capacity: 2, priceCents: 10000 });
    await publishEvent(e1.id);

    const r1 = await app.inject({
      method: "POST",
      url: `/api/events/${e1.id}/purchases`,
      headers: { cookie: participantCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    const t1 = r1.json() as { ticketId: string; code: string };
    await settleTicket(t1.ticketId);

    // Visitor -> 401
    expect(
      (await app.inject({ method: "GET", url: `/api/organizer/events/${e1.id}/dashboard` })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/organizer/events/${e1.id}/check-in`,
          payload: { code: t1.code },
        })
      ).statusCode,
    ).toBe(401);

    // Participant -> 403
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/organizer/events/${e1.id}/dashboard`,
          headers: { cookie: participantCookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/organizer/events/${e1.id}/check-in`,
          headers: { cookie: participantCookie },
          payload: { code: t1.code },
        })
      ).statusCode,
    ).toBe(403);

    // Foreign organizer -> 404 without leaking metrics or ticket status
    const foreignDash = await app.inject({
      method: "GET",
      url: `/api/organizer/events/${e1.id}/dashboard`,
      headers: { cookie: orgBCookie },
    });
    expect(foreignDash.statusCode).toBe(404);
    expect(foreignDash.json()).toEqual({
      error: "event_not_found",
      message: "Evento não encontrado.",
    });

    const foreignCheckIn = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${e1.id}/check-in`,
      headers: { cookie: orgBCookie },
      payload: { code: t1.code },
    });
    expect(foreignCheckIn.statusCode).toBe(404);
    expect(foreignCheckIn.json()).toEqual({
      error: "event_not_found",
      message: "Evento não encontrado.",
    });

    // Concurrent HTTP duplicate check-in -> 1 x 200, 9 x 409
    const burst = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: "POST",
          url: `/api/organizer/events/${e1.id}/check-in`,
          headers: { cookie: orgACookie },
          payload: { code: t1.code },
        }),
      ),
    );
    expect(burst.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(burst.filter((r) => r.statusCode === 409)).toHaveLength(9);
  });
});
