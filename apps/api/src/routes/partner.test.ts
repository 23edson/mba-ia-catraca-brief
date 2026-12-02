import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { runMigrations } from "../db/migrate.js";
import { createPool } from "../db/pool.js";
import { DEMO_PARTNER_API_KEY, runSeed } from "../db/seed.js";
import { loginCookie, ORG_A, PARTICIPANT, validEvent } from "../test-helpers.js";

const pool = createPool(loadConfig().databaseUrl);

let app: FastifyInstance;
let orgCookie: string;
let partCookie: string;

const PARTNER_HEADERS = { "x-api-key": DEMO_PARTNER_API_KEY };

async function createDraftEvent(over: Record<string, unknown> = {}): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/api/organizer/events",
    headers: { cookie: orgCookie },
    payload: validEvent({ capacity: 2, priceCents: 10_000, ...over }),
  });
  expect(created.statusCode).toBe(201);
  return created.json().id as string;
}

async function createPublishedEvent(over: Record<string, unknown> = {}): Promise<string> {
  const id = await createDraftEvent(over);
  const pub = await app.inject({
    method: "POST",
    url: `/api/organizer/events/${id}/publish`,
    headers: { cookie: orgCookie },
  });
  expect(pub.statusCode).toBe(200);
  return id;
}

async function waitForTicketStatus(
  targetApp: FastifyInstance,
  ticketId: string,
  expected: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await targetApp.inject({
      method: "GET",
      url: `/api/partner/tickets/${ticketId}`,
      headers: PARTNER_HEADERS,
    });
    if (res.statusCode === 200 && res.json().status === expected) {
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ticket ${ticketId} to reach ${expected}`);
}

describe("routes/partner (fixed-contract Partner API)", () => {
  beforeAll(() => runMigrations(pool));

  beforeEach(async () => {
    await pool.query(
      "TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE",
    );
    await runSeed(pool);
    app = await buildApp({ pool });
    orgCookie = await loginCookie(app, ORG_A);
    partCookie = await loginCookie(app, PARTICIPANT);
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(() => pool.end());

  it("enforces 401 unauthorized on all 3 partner routes for missing key, wrong key, session cookies, and malformed JSON", async () => {
    const e1 = await createPublishedEvent({ capacity: 5, priceCents: 10_000 });
    const seedPurchase = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1}/purchases`,
      headers: PARTNER_HEADERS,
      payload: { buyerEmail: "seed@example.com", cardNumber: "4000000000000001" },
    });
    expect(seedPurchase.statusCode).toBe(202);
    const t1 = seedPurchase.json().ticketId as string;

    const unauthorizedHeaders: Array<Record<string, string>> = [
      {},
      { "x-api-key": "" },
      { "x-api-key": "wrong-key" },
      { cookie: orgCookie },
      { cookie: partCookie },
    ];

    for (const headers of unauthorizedHeaders) {
      const listRes = await app.inject({
        method: "GET",
        url: "/api/partner/events",
        headers,
      });
      expect(listRes.statusCode).toBe(401);
      expect(listRes.json()).toEqual({ error: "unauthorized" });

      const buyRes = await app.inject({
        method: "POST",
        url: `/api/partner/events/${e1}/purchases`,
        headers,
        payload: { buyerEmail: "ana@example.com", cardNumber: "4000000000000001" },
      });
      expect(buyRes.statusCode).toBe(401);
      expect(buyRes.json()).toEqual({ error: "unauthorized" });

      const ticketRes = await app.inject({
        method: "GET",
        url: `/api/partner/tickets/${t1}`,
        headers,
      });
      expect(ticketRes.statusCode).toBe(401);
      expect(ticketRes.json()).toEqual({ error: "unauthorized" });
    }

    // Valid key authenticates all three routes
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/partner/events",
          headers: PARTNER_HEADERS,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/partner/events/${e1}/purchases`,
          headers: PARTNER_HEADERS,
          payload: { buyerEmail: "ok@example.com", cardNumber: "4000000000000001" },
        })
      ).statusCode,
    ).toBe(202);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/partner/tickets/${t1}`,
          headers: PARTNER_HEADERS,
        })
      ).statusCode,
    ).toBe(200);

    // Invalid/missing key + malformed JSON, text/plain, or invalid fields -> still 401 before body parsing
    const beforeTickets = (
      await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")
    ).rows[0]?.n;
    const beforeJobs = (
      await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs")
    ).rows[0]?.n;

    for (const keyHeaders of [{}, { "x-api-key": "wrong-key" }] as Array<
      Record<string, string>
    >) {
      const badJson = await app.inject({
        method: "POST",
        url: "/api/partner/events/evt_missing/purchases",
        headers: { ...keyHeaders, "content-type": "application/json" },
        payload: "{bad",
      });
      expect(badJson.statusCode).toBe(401);
      expect(badJson.json()).toEqual({ error: "unauthorized" });

      const textPlain = await app.inject({
        method: "POST",
        url: "/api/partner/events/evt_missing/purchases",
        headers: { ...keyHeaders, "content-type": "text/plain" },
        payload: "raw",
      });
      expect(textPlain.statusCode).toBe(401);
      expect(textPlain.json()).toEqual({ error: "unauthorized" });

      const invalidFields = await app.inject({
        method: "POST",
        url: "/api/partner/events/evt_missing/purchases",
        headers: keyHeaders,
        payload: { buyerEmail: "bad", cardNumber: "123" },
      });
      expect(invalidFields.statusCode).toBe(401);
      expect(invalidFields.json()).toEqual({ error: "unauthorized" });
    }

    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")).rows[0]?.n,
    ).toBe(beforeTickets);
    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs")).rows[0]?.n,
    ).toBe(beforeJobs);
  });

  it("lists only published non-cancelled events with exact five keys and accurate cross-channel availableSeats", async () => {
    const eDraft = await createDraftEvent({
      name: "Draft Show",
      capacity: 2,
      priceCents: 10_000,
    });
    const ePub = await createPublishedEvent({
      name: "Published Show",
      capacity: 5,
      priceCents: 25_000,
    });
    const eCanc = await createPublishedEvent({
      name: "Cancelled Show",
      capacity: 3,
      priceCents: 15_000,
    });
    await pool.query(
      "UPDATE events SET status = 'cancelled', cancelled_at = now() WHERE id = $1",
      [eCanc],
    );

    // 1 pending storefront ticket
    const webBuy = await app.inject({
      method: "POST",
      url: `/api/events/${ePub}/purchases`,
      headers: { cookie: partCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    expect(webBuy.statusCode).toBe(202);

    // 1 confirmed Partner API ticket + 1 declined + 1 cancelled + 1 refunded
    await pool.query(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
       VALUES
         ('tkt_conf_p', $1, NULL, 'conf@example.com', 'CONF2345', 25000, 'confirmed'),
         ('tkt_decl_p', $1, NULL, 'decl@example.com', 'DECL2345', 25000, 'declined'),
         ('tkt_canc_p', $1, NULL, 'canc@example.com', 'CANC2345', 25000, 'cancelled'),
         ('tkt_refd_p', $1, NULL, 'refd@example.com', 'REFD2345', 25000, 'refunded')`,
      [ePub],
    );

    const beforePubRes = await app.inject({
      method: "GET",
      url: "/api/partner/events",
      headers: PARTNER_HEADERS,
    });
    expect(beforePubRes.statusCode).toBe(200);
    const beforePubList = beforePubRes.json() as Array<Record<string, unknown>>;
    expect(Array.isArray(beforePubList)).toBe(true);
    expect(beforePubList.map((e) => e.id)).toEqual([ePub]);
    expect(Object.keys(beforePubList[0] ?? {}).sort()).toEqual([
      "availableSeats",
      "id",
      "name",
      "priceCents",
      "startsAt",
    ]);
    expect(beforePubList[0]).toMatchObject({
      id: ePub,
      name: "Published Show",
      priceCents: 25_000,
      availableSeats: 3,
    });

    // Storefront agrees on exact availableSeats
    const storefrontRes = await app.inject({ method: "GET", url: "/api/events" });
    expect(storefrontRes.statusCode).toBe(200);
    const storefrontEvent = (
      storefrontRes.json().events as Array<{ id: string; availableSeats: number }>
    ).find((e) => e.id === ePub);
    expect(storefrontEvent?.availableSeats).toBe(3);

    // Publish draft event -> immediately visible in Partner API
    const pubDraft = await app.inject({
      method: "POST",
      url: `/api/organizer/events/${eDraft}/publish`,
      headers: { cookie: orgCookie },
    });
    expect(pubDraft.statusCode).toBe(200);

    const afterPubRes = await app.inject({
      method: "GET",
      url: "/api/partner/events",
      headers: PARTNER_HEADERS,
    });
    expect(afterPubRes.statusCode).toBe(200);
    const afterPubList = afterPubRes.json() as Array<Record<string, unknown>>;
    expect(afterPubList).toHaveLength(2);
    const foundDraft = afterPubList.find((e) => e.id === eDraft);
    expect(foundDraft).toBeDefined();
    expect(Object.keys(foundDraft ?? {}).sort()).toEqual([
      "availableSeats",
      "id",
      "name",
      "priceCents",
      "startsAt",
    ]);
    expect(foundDraft).toMatchObject({
      id: eDraft,
      name: "Draft Show",
      priceCents: 10_000,
      availableSeats: 2,
    });
    expect(Number.isNaN(Date.parse(String(foundDraft?.startsAt)))).toBe(false);
  });

  it("enforces 422 invalid_request before 404 event_not_available on malformed JSON and invalid fields", async () => {
    const rawCases: Array<{ headers: Record<string, string>; payload?: string }> = [
      {
        headers: { ...PARTNER_HEADERS, "content-type": "application/json" },
        payload: "{bad",
      },
      {
        headers: { ...PARTNER_HEADERS, "content-type": "application/json" },
        payload: "",
      },
      {
        headers: { ...PARTNER_HEADERS },
        payload: "",
      },
      {
        headers: { ...PARTNER_HEADERS, "content-type": "text/plain" },
        payload: "hello",
      },
      {
        headers: { ...PARTNER_HEADERS, "content-type": "application/json" },
        payload: "null",
      },
    ];

    for (const c of rawCases) {
      const res = await app.inject({
        method: "POST",
        url: "/api/partner/events/evt_does_not_exist/purchases",
        headers: c.headers,
        payload: c.payload,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: "invalid_request" });
    }

    const jsonCases: unknown[] = [
      {},
      { cardNumber: "4000000000000001" },
      { buyerEmail: "", cardNumber: "4000000000000001" },
      { buyerEmail: "not-an-email", cardNumber: "4000000000000001" },
      { buyerEmail: "a@b.com", cardNumber: "123" },
      { buyerEmail: "a@b.com", cardNumber: "4000 0000 0000 0001" },
      { buyerEmail: "a@b.com", cardNumber: " 4000000000000001" },
      { buyerEmail: "a@b.com", cardNumber: 4000000000000001 },
    ];

    for (const payload of jsonCases) {
      const res = await app.inject({
        method: "POST",
        url: "/api/partner/events/evt_does_not_exist/purchases",
        headers: PARTNER_HEADERS,
        payload: payload as object,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: "invalid_request" });
    }

    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")).rows[0]?.n,
    ).toBe(0);
    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs")).rows[0]?.n,
    ).toBe(0);
  });

  it("returns 404 event_not_available for nonexistent, draft, and cancelled events", async () => {
    const eDraft = await createDraftEvent();
    const eCanc = await createPublishedEvent();
    await pool.query(
      "UPDATE events SET status = 'cancelled', cancelled_at = now() WHERE id = $1",
      [eCanc],
    );

    for (const id of ["evt_missing", eDraft, eCanc]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/partner/events/${id}/purchases`,
        headers: PARTNER_HEADERS,
        payload: { buyerEmail: "ana@example.com", cardNumber: "4000000000000001" },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "event_not_available" });
    }

    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets")).rows[0]?.n,
    ).toBe(0);
    expect(
      (await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs")).rows[0]?.n,
    ).toBe(0);
  });

  it("creates channel-neutral pending ticket, shares storefront seat pool, resolves via poller, and never stores full PAN", async () => {
    const e1 = await createPublishedEvent({ capacity: 2, priceCents: 10_000 });
    const startedAt = Date.now();
    const res = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1}/purchases`,
      headers: PARTNER_HEADERS,
      payload: {
        buyerEmail: "  Ana@Example.com ",
        cardNumber: "4000000000000003",
      },
    });
    expect(res.statusCode).toBe(202);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["code", "status", "ticketId"]);
    expect(body.status).toBe("pending");
    expect(body.ticketId).toMatch(/^tkt_[0-9a-f]{16}$/);
    expect(body.code).toMatch(/^[2-9A-HJ-NP-Y]{8}$/);

    const dbTicket = (
      await pool.query<{
        user_id: string | null;
        buyer_email: string;
        price_cents: number;
      }>("SELECT user_id, buyer_email, price_cents FROM tickets WHERE id = $1", [body.ticketId])
    ).rows[0];
    expect(dbTicket).toEqual({
      user_id: null,
      buyer_email: "ana@example.com",
      price_cents: 10_000,
    });

    const dbJob = (
      await pool.query<{ card_last4: string | null }>(
        "SELECT card_last4 FROM payment_jobs WHERE ticket_id = $1",
        [body.ticketId],
      )
    ).rows[0];
    expect(dbJob?.card_last4).toBe("0003");

    const dumpTickets = JSON.stringify((await pool.query("SELECT * FROM tickets")).rows);
    const dumpJobs = JSON.stringify((await pool.query("SELECT * FROM payment_jobs")).rows);
    expect(dumpTickets).not.toContain("4000000000000003");
    expect(dumpJobs).not.toContain("4000000000000003");

    // Shared seat pool on both partner and public storefront; excluded from /api/me/tickets
    const partnerEvents = (
      await app.inject({
        method: "GET",
        url: "/api/partner/events",
        headers: PARTNER_HEADERS,
      })
    ).json() as Array<{ id: string; availableSeats: number }>;
    expect(partnerEvents.find((e) => e.id === e1)?.availableSeats).toBe(1);

    const storefrontEvents = (await app.inject({ method: "GET", url: "/api/events" })).json()
      .events as Array<{ id: string; availableSeats: number }>;
    expect(storefrontEvents.find((e) => e.id === e1)?.availableSeats).toBe(1);

    const myTickets = await app.inject({
      method: "GET",
      url: "/api/me/tickets",
      headers: { cookie: partCookie },
    });
    expect(myTickets.statusCode).toBe(200);
    expect(myTickets.json().tickets).toEqual([]);

    // Exercise poller resolution on a 1-seat event (0002 declines -> releases seat, 0001 confirms)
    const pollerApp = await buildApp({ pool, startPoller: true, pollerPollMs: 20 });
    try {
      const eSingle = await createPublishedEvent({ capacity: 1, priceCents: 8_000 });
      const declBuy = await pollerApp.inject({
        method: "POST",
        url: `/api/partner/events/${eSingle}/purchases`,
        headers: PARTNER_HEADERS,
        payload: { buyerEmail: "decl@example.com", cardNumber: "4000000000000002" },
      });
      expect(declBuy.statusCode).toBe(202);
      const declId = declBuy.json().ticketId as string;

      await waitForTicketStatus(pollerApp, declId, "declined");

      const afterDecline = (
        await pollerApp.inject({
          method: "GET",
          url: "/api/partner/events",
          headers: PARTNER_HEADERS,
        })
      ).json() as Array<{ id: string; availableSeats: number }>;
      expect(afterDecline.find((e) => e.id === eSingle)?.availableSeats).toBe(1);

      const confBuy = await pollerApp.inject({
        method: "POST",
        url: `/api/partner/events/${eSingle}/purchases`,
        headers: PARTNER_HEADERS,
        payload: { buyerEmail: "conf@example.com", cardNumber: "4000000000000001" },
      });
      expect(confBuy.statusCode).toBe(202);
      const confId = confBuy.json().ticketId as string;

      await waitForTicketStatus(pollerApp, confId, "confirmed");
      const afterConfirm = (
        await pollerApp.inject({
          method: "GET",
          url: "/api/partner/events",
          headers: PARTNER_HEADERS,
        })
      ).json() as Array<{ id: string; availableSeats: number }>;
      expect(afterConfirm.find((e) => e.id === eSingle)?.availableSeats).toBe(0);
    } finally {
      await pollerApp.close();
    }
  });

  it("enforces exact 5x 202 and 25x 409 sold_out across two rounds of 30 simultaneous purchases on 5-seat events", async () => {
    const e4 = await createPublishedEvent({ name: "Partner Burst E4", capacity: 5, priceCents: 5_000 });
    const e5 = await createPublishedEvent({ name: "Partner Burst E5", capacity: 5, priceCents: 5_000 });

    for (const [roundIdx, eventId] of [e4, e5].entries()) {
      const responses = await Promise.all(
        Array.from({ length: 30 }, (_, i) =>
          app.inject({
            method: "POST",
            url: `/api/partner/events/${eventId}/purchases`,
            headers: PARTNER_HEADERS,
            payload: {
              buyerEmail: `buyer-r${roundIdx + 1}-${i + 1}@example.com`,
              cardNumber: "4000000000000001",
            },
          }),
        ),
      );

      const ok202 = responses.filter((r) => r.statusCode === 202);
      const soldOut409 = responses.filter((r) => r.statusCode === 409);
      const errors500 = responses.filter((r) => r.statusCode >= 500);

      expect(errors500).toHaveLength(0);
      expect(ok202).toHaveLength(5);
      expect(soldOut409).toHaveLength(25);

      for (const r of ok202) {
        const j = r.json() as Record<string, unknown>;
        expect(Object.keys(j).sort()).toEqual(["code", "status", "ticketId"]);
        expect(j.status).toBe("pending");
      }
      for (const r of soldOut409) {
        expect(r.json()).toEqual({ error: "sold_out" });
      }
    }

    const attempt31 = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e4}/purchases`,
      headers: PARTNER_HEADERS,
      payload: { buyerEmail: "extra@example.com", cardNumber: "4000000000000001" },
    });
    expect(attempt31.statusCode).toBe(409);
    expect(attempt31.json()).toEqual({ error: "sold_out" });

    const partnerCatalog = (
      await app.inject({
        method: "GET",
        url: "/api/partner/events",
        headers: PARTNER_HEADERS,
      })
    ).json() as Array<{ id: string; availableSeats: number }>;

    for (const eventId of [e4, e5]) {
      expect(partnerCatalog.find((e) => e.id === eventId)?.availableSeats).toBe(0);
      const occ = (
        await pool.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n
           FROM tickets
           WHERE event_id = $1 AND status IN ('pending', 'confirmed')`,
          [eventId],
        )
      ).rows[0]?.n;
      expect(occ).toBe(5);
    }
  });

  it("queries Partner API and storefront tickets with exact five keys and checkedIn flag, and returns 404 ticket_not_found", async () => {
    const e1 = await createPublishedEvent({ capacity: 5, priceCents: 12_000 });

    const partnerBuy = await app.inject({
      method: "POST",
      url: `/api/partner/events/${e1}/purchases`,
      headers: PARTNER_HEADERS,
      payload: { buyerEmail: "partner-buyer@example.com", cardNumber: "4000000000000001" },
    });
    expect(partnerBuy.statusCode).toBe(202);
    const tPartner = partnerBuy.json() as { ticketId: string; code: string; status: string };

    const webBuy = await app.inject({
      method: "POST",
      url: `/api/events/${e1}/purchases`,
      headers: { cookie: partCookie },
      payload: { cardNumber: "4000000000000001" },
    });
    expect(webBuy.statusCode).toBe(202);
    const tWeb = webBuy.json() as { ticketId: string; code: string; status: string };

    for (const t of [tPartner, tWeb]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/partner/tickets/${t.ticketId}`,
        headers: PARTNER_HEADERS,
      });
      expect(res.statusCode).toBe(200);
      const json = res.json() as Record<string, unknown>;
      expect(Object.keys(json).sort()).toEqual([
        "checkedIn",
        "code",
        "eventId",
        "status",
        "ticketId",
      ]);
      expect(json).toEqual({
        ticketId: t.ticketId,
        code: t.code,
        eventId: e1,
        status: "pending",
        checkedIn: false,
      });
    }

    // Populate used_at on storefront ticket -> checkedIn flips to true
    await pool.query(
      "UPDATE tickets SET status = 'confirmed', used_at = now() WHERE id = $1",
      [tWeb.ticketId],
    );
    const checkedRes = await app.inject({
      method: "GET",
      url: `/api/partner/tickets/${tWeb.ticketId}`,
      headers: PARTNER_HEADERS,
    });
    expect(checkedRes.statusCode).toBe(200);
    expect(checkedRes.json()).toEqual({
      ticketId: tWeb.ticketId,
      code: tWeb.code,
      eventId: e1,
      status: "confirmed",
      checkedIn: true,
    });

    // Verify cancelled and refunded ticket statuses
    for (const st of ["cancelled", "refunded"] as const) {
      await pool.query("UPDATE tickets SET status = $1, used_at = NULL WHERE id = $2", [
        st,
        tPartner.ticketId,
      ]);
      const stRes = await app.inject({
        method: "GET",
        url: `/api/partner/tickets/${tPartner.ticketId}`,
        headers: PARTNER_HEADERS,
      });
      expect(stRes.statusCode).toBe(200);
      expect(stRes.json()).toEqual({
        ticketId: tPartner.ticketId,
        code: tPartner.code,
        eventId: e1,
        status: st,
        checkedIn: false,
      });
    }

    const notFound = await app.inject({
      method: "GET",
      url: "/api/partner/tickets/tkt_does_not_exist",
      headers: PARTNER_HEADERS,
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json()).toEqual({ error: "ticket_not_found" });
  });
});
