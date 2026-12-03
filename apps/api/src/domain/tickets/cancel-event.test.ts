import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { runMigrations } from "../../db/migrate.js";
import { createPool } from "../../db/pool.js";
import { runSeed } from "../../db/seed.js";
import { isoInDays, PARTICIPANT } from "../../test-helpers.js";
import { cancelEvent } from "./cancel-event.js";
import {
  computeAvailableSeats,
  countOccupiedSeats,
  reserveSeat,
  updateCapacity,
} from "./index.js";
import { processDuePaymentJobs, startPaymentPoller } from "./payment-poller.js";

const pool = createPool(loadConfig().databaseUrl);

async function insertEvent(
  id: string,
  opts: {
    organizerId?: string;
    capacity?: number;
    priceCents?: number;
    status?: "draft" | "published" | "cancelled";
    cancelledAt?: Date | null;
  } = {},
) {
  await pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status, cancelled_at)
     VALUES ($1, $2, $3, $4, 'Bar do Zé', $5, $6, $7, $8)`,
    [
      id,
      opts.organizerId ?? "usr_orga",
      `Evento ${id}`,
      isoInDays(7),
      opts.capacity ?? 6,
      opts.priceCents ?? 5000,
      opts.status ?? "published",
      opts.cancelledAt ?? null,
    ],
  );
}

describe("domain/tickets/cancel-event", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE",
    );
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  it("cancels published event and batch-transitions storefront and partner tickets while preserving declined", async () => {
    await insertEvent("evt_c1", { capacity: 6 });

    // Storefront confirmed + pending, Partner (user_id = NULL) confirmed + pending, plus 1 declined.
    await pool.query(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
       VALUES
         ('tkt_sf_conf', 'evt_c1', 'usr_participant', $1, 'CONF0001', 5000, 'confirmed'),
         ('tkt_pt_conf', 'evt_c1', NULL, 'partner1@example.com', 'CONF0002', 5000, 'confirmed'),
         ('tkt_sf_pend', 'evt_c1', 'usr_participant', $1, 'PEND0001', 5000, 'pending'),
         ('tkt_pt_pend', 'evt_c1', NULL, 'partner2@example.com', 'PEND0002', 5000, 'pending'),
         ('tkt_sf_decl', 'evt_c1', 'usr_participant', $1, 'DECL0001', 5000, 'declined')`,
      [PARTICIPANT],
    );
    await pool.query(
      `INSERT INTO payment_jobs (id, ticket_id, outcome, card_last4, run_at)
       VALUES
         ('job_sf_pend', 'tkt_sf_pend', 'confirmed', '0003', now() + interval '35 seconds'),
         ('job_pt_pend', 'tkt_pt_pend', 'confirmed', '0003', now() + interval '35 seconds')`,
    );

    const res = await cancelEvent(pool, {
      eventId: "evt_c1",
      organizerId: "usr_orga",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event.status).toBe("cancelled");
    expect(res.event.cancelled_at).toBeInstanceOf(Date);
    expect(res.refundedCount).toBe(2);
    expect(res.cancelledCount).toBe(2);

    const occupied = await countOccupiedSeats(pool, "evt_c1");
    expect(occupied).toBe(0);
    expect(computeAvailableSeats(res.event, occupied)).toBe(0);

    const ticketRows = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM tickets WHERE event_id = 'evt_c1' ORDER BY id ASC",
    );
    const byId = Object.fromEntries(ticketRows.rows.map((r) => [r.id, r.status]));
    expect(byId).toEqual({
      tkt_pt_conf: "refunded",
      tkt_pt_pend: "cancelled",
      tkt_sf_conf: "refunded",
      tkt_sf_decl: "declined",
      tkt_sf_pend: "cancelled",
    });

    const jobs = await pool.query<{ id: string; done_at: Date | null }>(
      "SELECT id, done_at FROM payment_jobs ORDER BY id ASC",
    );
    expect(jobs.rows).toEqual([
      { id: "job_pt_pend", done_at: null },
      { id: "job_sf_pend", done_at: null },
    ]);
  });

  it("rejects missing, foreign, draft, and already cancelled events without side effects", async () => {
    const fixedCancelledAt = new Date("2026-11-30T12:00:00.000Z");
    await insertEvent("evt_pub", { status: "published" });
    await insertEvent("evt_draft", { status: "draft" });
    await insertEvent("evt_canc", {
      status: "cancelled",
      cancelledAt: fixedCancelledAt,
    });

    const missing = await cancelEvent(pool, {
      eventId: "evt_missing",
      organizerId: "usr_orga",
    });
    expect(missing).toEqual({ ok: false, reason: "not_found" });

    const foreign = await cancelEvent(pool, {
      eventId: "evt_pub",
      organizerId: "usr_orgb",
    });
    expect(foreign).toEqual({ ok: false, reason: "not_found" });

    const draft = await cancelEvent(pool, {
      eventId: "evt_draft",
      organizerId: "usr_orga",
    });
    expect(draft).toEqual({ ok: false, reason: "event_not_published" });

    const already = await cancelEvent(pool, {
      eventId: "evt_canc",
      organizerId: "usr_orga",
    });
    expect(already).toEqual({ ok: false, reason: "event_already_cancelled" });

    const rows = await pool.query<{
      id: string;
      status: string;
      cancelled_at: Date | null;
    }>("SELECT id, status, cancelled_at FROM events ORDER BY id ASC");
    expect(rows.rows).toEqual([
      { id: "evt_canc", status: "cancelled", cancelled_at: fixedCancelledAt },
      { id: "evt_draft", status: "draft", cancelled_at: null },
      { id: "evt_pub", status: "published", cancelled_at: null },
    ]);
  });

  it("preserves cancelled and refunded tickets when late 0003/0004 payment_jobs fire", async () => {
    await insertEvent("evt_late", { capacity: 5 });

    const fast = await reserveSeat(pool, {
      eventId: "evt_late",
      userId: "usr_participant",
      buyerEmail: PARTICIPANT,
      cardNumber: "4000000000000001",
      gatewayEnv: { GATEWAY_FAST_MS: "0" },
    });
    expect(fast.ok).toBe(true);
    if (!fast.ok) return;
    await processDuePaymentJobs(pool);

    const slowApprove = await reserveSeat(pool, {
      eventId: "evt_late",
      userId: "usr_participant",
      buyerEmail: PARTICIPANT,
      cardNumber: "4000000000000003",
      gatewayEnv: {},
    });
    const slowDecline = await reserveSeat(pool, {
      eventId: "evt_late",
      userId: null,
      buyerEmail: "partner@example.com",
      cardNumber: "4000000000000004",
      gatewayEnv: {},
    });
    expect(slowApprove.ok).toBe(true);
    expect(slowDecline.ok).toBe(true);
    if (!slowApprove.ok || !slowDecline.ok) return;

    const cancelled = await cancelEvent(pool, {
      eventId: "evt_late",
      organizerId: "usr_orga",
    });
    expect(cancelled.ok).toBe(true);

    // Advance slow jobs past run_at and run poller.
    await pool.query(
      "UPDATE payment_jobs SET run_at = now() - interval '1 second' WHERE ticket_id = ANY($1)",
      [[slowApprove.ticket.id, slowDecline.ticket.id]],
    );
    const processed = await processDuePaymentJobs(pool);
    expect(processed).toBe(2);

    const tickets = await pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM tickets WHERE event_id = 'evt_late'",
    );
    const statusById = Object.fromEntries(tickets.rows.map((r) => [r.id, r.status]));
    expect(statusById[fast.ticket.id]).toBe("refunded");
    expect(statusById[slowApprove.ticket.id]).toBe("cancelled");
    expect(statusById[slowDecline.ticket.id]).toBe("cancelled");

    const pendingJobs = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM payment_jobs WHERE done_at IS NULL",
    );
    expect(pendingJobs.rows[0]?.n).toBe(0);
  });

  it("serializes concurrent reserveSeat and updateCapacity calls against cancelEvent", async () => {
    for (let i = 0; i < 20; i += 1) {
      const eventId = `evt_race_${i}`;
      await insertEvent(eventId, { capacity: 10 });

      const [r1, r2, r3, r4, capRes, cancelRes] = await Promise.all([
        reserveSeat(pool, {
          eventId,
          userId: "usr_participant",
          buyerEmail: PARTICIPANT,
          cardNumber: "4000000000000003",
          gatewayEnv: {},
        }),
        reserveSeat(pool, {
          eventId,
          userId: "usr_participant",
          buyerEmail: PARTICIPANT,
          cardNumber: "4000000000000003",
          gatewayEnv: {},
        }),
        reserveSeat(pool, {
          eventId,
          userId: "usr_participant",
          buyerEmail: PARTICIPANT,
          cardNumber: "4000000000000003",
          gatewayEnv: {},
        }),
        reserveSeat(pool, {
          eventId,
          userId: "usr_participant",
          buyerEmail: PARTICIPANT,
          cardNumber: "4000000000000003",
          gatewayEnv: {},
        }),
        updateCapacity(pool, {
          eventId,
          organizerId: "usr_orga",
          capacity: 8,
        }),
        cancelEvent(pool, {
          eventId,
          organizerId: "usr_orga",
        }),
      ]);

      expect(cancelRes.ok).toBe(true);
      if (!capRes.ok) {
        expect(capRes.reason).toBe("event_cancelled");
      }

      const evRow = (
        await pool.query<{ status: "cancelled"; capacity: number }>(
          "SELECT status, capacity FROM events WHERE id = $1",
          [eventId],
        )
      ).rows[0];
      expect(evRow?.status).toBe("cancelled");

      const occupied = await countOccupiedSeats(pool, eventId);
      expect(occupied).toBe(0);
      if (evRow) {
        expect(computeAvailableSeats(evRow, occupied)).toBe(0);
      }

      for (const r of [r1, r2, r3, r4]) {
        if (r.ok) {
          const t = (
            await pool.query<{ status: string }>(
              "SELECT status FROM tickets WHERE id = $1",
              [r.ticket.id],
            )
          ).rows[0];
          expect(t?.status).toBe("cancelled");
        } else {
          expect(r.reason).toBe("event_not_available");
        }
      }

      const surviving = await pool.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n
         FROM tickets
         WHERE event_id = $1 AND status IN ('pending', 'confirmed')`,
        [eventId],
      );
      expect(surviving.rows[0]?.n).toBe(0);
    }
  });

  it("completes 30 concurrent multi-ticket cancellation bursts against an active fast poller with zero 40P01 deadlocks", async () => {
    const pollerErrors: unknown[] = [];
    const poller = startPaymentPoller({
      pool,
      pollMs: 5,
      logger: { error: (err) => pollerErrors.push(err) },
    });

    try {
      const eventIds = Array.from({ length: 30 }, (_, idx) => `evt_dl_${idx}`);
      for (const eventId of eventIds) {
        await insertEvent(eventId, { capacity: 10 });
      }

      for (const eventId of eventIds) {
        await Promise.all(
          Array.from({ length: 6 }, (_, j) =>
            reserveSeat(pool, {
              eventId,
              userId: "usr_participant",
              buyerEmail: PARTICIPANT,
              cardNumber:
                j % 2 === 0 ? "4000000000000001" : "4000000000000002",
              gatewayEnv: { GATEWAY_FAST_MS: "10" },
            }),
          ),
        );
      }

      const cancelResults = await Promise.all(
        eventIds.map((eventId) =>
          cancelEvent(pool, { eventId, organizerId: "usr_orga" }),
        ),
      );
      for (const r of cancelResults) {
        expect(r.ok).toBe(true);
      }

      // Wait past GATEWAY_FAST_MS = 10ms and drain any remaining due jobs.
      await new Promise((resolve) => setTimeout(resolve, 40));
      while ((await processDuePaymentJobs(pool, 50)) > 0) {
        // drain
      }
    } finally {
      await poller.stop();
    }

    expect(pollerErrors).toEqual([]);

    const nonCancelledEvents = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM events WHERE status <> 'cancelled'",
    );
    expect(nonCancelledEvents.rows[0]?.n).toBe(0);

    const activeTickets = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM tickets WHERE status IN ('pending', 'confirmed')",
    );
    expect(activeTickets.rows[0]?.n).toBe(0);

    const closedJobs = await pool.query<{ done: number; total: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE done_at IS NOT NULL)::int AS done,
         COUNT(*)::int AS total
       FROM payment_jobs`,
    );
    expect(closedJobs.rows[0]).toEqual({ done: 180, total: 180 });
  });
});
