import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { runMigrations } from "../../db/migrate.js";
import { createPool } from "../../db/pool.js";
import { runSeed } from "../../db/seed.js";
import { isoInDays } from "../../test-helpers.js";
import { computeAvailableSeats, countOccupiedSeats, reserveSeat } from "./index.js";
import { processDuePaymentJobs, startPaymentPoller } from "./payment-poller.js";

const pool = createPool(loadConfig().databaseUrl);

async function seedEvent(id: string, capacity = 10) {
  await pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status)
     VALUES ($1, 'usr_orga', $2, $3, 'Bar do Zé', $4, 10000, 'published')`,
    [id, `Evento ${id}`, isoInDays(7), capacity],
  );
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs: number, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("domain/tickets/payment-poller", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  it(
    "resolves multiple default-mode 0001 purchases with p100 < 5000ms",
    async () => {
      await seedEvent("evt_lat", 10);
      const startedAt = Date.now();
      const ticketIds: string[] = [];

      // Explicitly clear GATEWAY_FAST_MS so real ADR-002 default delays (2.0-4.0s) execute.
      const defaultEnv: NodeJS.ProcessEnv = {};
      for (let i = 0; i < 5; i += 1) {
        const res = await reserveSeat(pool, {
          eventId: "evt_lat",
          userId: "usr_participant",
          buyerEmail: "participante@demo.catraca",
          cardNumber: "4000000000000001",
          gatewayEnv: defaultEnv,
        });
        expect(res.ok).toBe(true);
        if (res.ok) ticketIds.push(res.ticket.id);
      }

      const poller = startPaymentPoller({ pool, pollMs: 100 });
      try {
        await waitFor(async () => {
          const res = await pool.query<{ n: number }>(
            "SELECT COUNT(*)::int AS n FROM tickets WHERE id = ANY($1) AND status = 'confirmed'",
            [ticketIds],
          );
          return res.rows[0]?.n === 5;
        }, 5_000);
        const elapsedMs = Date.now() - startedAt;
        expect(elapsedMs).toBeGreaterThanOrEqual(1_900);
        expect(elapsedMs).toBeLessThan(5_000);

        const jobs = await pool.query<{ n: number }>(
          "SELECT COUNT(*)::int AS n FROM payment_jobs WHERE ticket_id = ANY($1) AND done_at IS NOT NULL",
          [ticketIds],
        );
        expect(jobs.rows[0]?.n).toBe(5);
      } finally {
        await poller.stop();
      }
    },
    10_000,
  );

  it("releases seat when 0002 or 0004 job declines", async () => {
    await seedEvent("evt_decline", 1);
    const first = await reserveSeat(pool, {
      eventId: "evt_decline",
      userId: "usr_participant",
      buyerEmail: "participante@demo.catraca",
      cardNumber: "4000000000000004",
      gatewayEnv: { GATEWAY_FAST_MS: "0" },
    });
    expect(first.ok).toBe(true);
    expect(computeAvailableSeats({ status: "published", capacity: 1 }, await countOccupiedSeats(pool, "evt_decline"))).toBe(0);

    const processed = await processDuePaymentJobs(pool);
    expect(processed).toBe(1);

    if (first.ok) {
      const row = (
        await pool.query<{ status: string }>("SELECT status FROM tickets WHERE id = $1", [
          first.ticket.id,
        ])
      ).rows[0];
      expect(row?.status).toBe("declined");
    }
    expect(computeAvailableSeats({ status: "published", capacity: 1 }, await countOccupiedSeats(pool, "evt_decline"))).toBe(1);

    const retry = await reserveSeat(pool, {
      eventId: "evt_decline",
      userId: "usr_participant",
      buyerEmail: "participante@demo.catraca",
      cardNumber: "4000000000000001",
    });
    expect(retry.ok).toBe(true);
  });

  it("recovers overdue jobs after simulated API restart", async () => {
    await seedEvent("evt_restart", 2);
    const res = await reserveSeat(pool, {
      eventId: "evt_restart",
      userId: "usr_participant",
      buyerEmail: "participante@demo.catraca",
      cardNumber: "4000000000000003",
      gatewayEnv: {},
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Simulate process down while job becomes due.
    const poller1 = startPaymentPoller({ pool, pollMs: 20 });
    await poller1.stop();
    await pool.query("UPDATE payment_jobs SET run_at = now() - interval '1 second' WHERE ticket_id = $1", [
      res.ticket.id,
    ]);

    const poller2 = startPaymentPoller({ pool, pollMs: 20 });
    try {
      await waitFor(async () => {
        const t = await pool.query<{ status: string }>("SELECT status FROM tickets WHERE id = $1", [
          res.ticket.id,
        ]);
        return t.rows[0]?.status === "confirmed";
      }, 2_000);
      const job = await pool.query<{ done_at: Date | null }>(
        "SELECT done_at FROM payment_jobs WHERE ticket_id = $1",
        [res.ticket.id],
      );
      expect(job.rows[0]?.done_at).not.toBeNull();
    } finally {
      await poller2.stop();
    }
  });

  it("runs two concurrent poller instances without duplicate updates and preserves cancelled/refunded", async () => {
    await seedEvent("evt_dual", 25);

    for (let i = 0; i < 16; i += 1) {
      const outcome = i < 8 ? "confirmed" : "declined";
      await pool.query(
        `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
         VALUES ($1, 'evt_dual', 'usr_participant', 'participante@demo.catraca', $2, 10000, 'pending')`,
        [`tkt_p_${i}`, `DUAL00${String(i).padStart(2, "0")}`],
      );
      await pool.query(
        `INSERT INTO payment_jobs (id, ticket_id, outcome, card_last4, run_at)
         VALUES ($1, $2, $3, '0001', now() - interval '1 second')`,
        [`job_p_${i}`, `tkt_p_${i}`, outcome],
      );
    }

    const frozen: Array<{ id: string; code: string; status: string; outcome: string }> = [
      { id: "tkt_c_0", code: "FRZN0001", status: "cancelled", outcome: "confirmed" },
      { id: "tkt_c_1", code: "FRZN0002", status: "cancelled", outcome: "confirmed" },
      { id: "tkt_r_0", code: "FRZN0003", status: "refunded", outcome: "declined" },
      { id: "tkt_r_1", code: "FRZN0004", status: "refunded", outcome: "declined" },
    ];
    for (const item of frozen) {
      await pool.query(
        `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
         VALUES ($1, 'evt_dual', 'usr_participant', 'participante@demo.catraca', $2, 10000, $3)`,
        [item.id, item.code, item.status],
      );
      await pool.query(
        `INSERT INTO payment_jobs (id, ticket_id, outcome, card_last4, run_at)
         VALUES ($1, $2, $3, '0003', now() - interval '1 second')`,
        [`job_${item.id}`, item.id, item.outcome],
      );
    }

    const errors: unknown[] = [];
    const logger = { error: (err: unknown) => errors.push(err) };
    const p1 = startPaymentPoller({ pool, pollMs: 10, logger });
    const p2 = startPaymentPoller({ pool, pollMs: 10, logger });
    try {
      await waitFor(async () => {
        const res = await pool.query<{ n: number }>(
          "SELECT COUNT(*)::int AS n FROM payment_jobs WHERE done_at IS NOT NULL",
        );
        return res.rows[0]?.n === 20;
      }, 3_000);
    } finally {
      await Promise.all([p1.stop(), p2.stop()]);
    }

    expect(errors).toEqual([]);
    const counts = await pool.query<{ status: string; n: number }>(
      "SELECT status, COUNT(*)::int AS n FROM tickets WHERE event_id = 'evt_dual' GROUP BY status",
    );
    const byStatus = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
    expect(byStatus).toEqual({
      confirmed: 8,
      declined: 8,
      cancelled: 2,
      refunded: 2,
    });
  });

  it("survives transient query error and drains active cycle on stop", async () => {
    await seedEvent("evt_resilient", 2);
    const res = await reserveSeat(pool, {
      eventId: "evt_resilient",
      userId: "usr_participant",
      buyerEmail: "participante@demo.catraca",
      cardNumber: "4000000000000001",
      gatewayEnv: { GATEWAY_FAST_MS: "0" },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    let failFirst = true;
    const errors: unknown[] = [];
    const flakyPool = {
      connect: async () => {
        if (failFirst) {
          failFirst = false;
          throw new Error("transient db failure");
        }
        return pool.connect();
      },
    } as unknown as pg.Pool;

    const poller = startPaymentPoller({
      pool: flakyPool,
      pollMs: 15,
      logger: { error: (err) => errors.push(err) },
    });
    try {
      await waitFor(async () => {
        const t = await pool.query<{ status: string }>("SELECT status FROM tickets WHERE id = $1", [
          res.ticket.id,
        ]);
        return t.rows[0]?.status === "confirmed";
      }, 2_000);
      expect(errors).toHaveLength(1);
    } finally {
      await poller.stop();
    }
  });
});
