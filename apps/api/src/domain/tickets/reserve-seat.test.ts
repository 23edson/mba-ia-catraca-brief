import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { runMigrations } from "../../db/migrate.js";
import { createPool } from "../../db/pool.js";
import { runSeed } from "../../db/seed.js";
import { isoInDays } from "../../test-helpers.js";
import {
  computeAvailableSeats,
  countOccupiedSeats,
  reserveSeat,
  updateCapacity,
} from "./index.js";

const pool = createPool(loadConfig().databaseUrl);

async function seedEvent(id: string, capacity = 5, status = "published", priceCents = 10_000) {
  await pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status)
     VALUES ($1, 'usr_orga', $2, $3, 'Bar do Zé', $4, $5, $6)`,
    [id, `Evento ${id}`, isoInDays(7), capacity, priceCents, status],
  );
}

describe("domain/tickets (schema, occupancy, reserveSeat, updateCapacity)", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query("TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE");
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  it("enforces tickets and payment_jobs schema constraints and indexes", async () => {
    await seedEvent("evt_schema", 10);

    const indexes = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE tablename IN ('tickets', 'payment_jobs')`,
    );
    const byName = new Map(indexes.rows.map((r) => [r.indexname, r.indexdef]));
    expect(byName.get("idx_tickets_event_status")).toContain("(event_id, status)");
    expect(byName.get("idx_payment_jobs_due")).toContain("(run_at)");
    expect(byName.get("idx_payment_jobs_due")).toContain("done_at IS NULL");

    const statuses = ["pending", "confirmed", "declined", "cancelled", "refunded"] as const;
    for (let i = 0; i < statuses.length; i += 1) {
      await pool.query(
        `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status, used_at)
         VALUES ($1, 'evt_schema', $2, 'a@example.com', $3, 5000, $4, $5)`,
        [
          `tkt_s${i}`,
          i === 0 ? null : "usr_participant",
          `CODE000${i}`,
          statuses[i],
          statuses[i] === "confirmed" ? new Date() : null,
        ],
      );
    }

    await expect(
      pool.query(
        `INSERT INTO tickets (id, event_id, buyer_email, code, price_cents, status)
         VALUES ('tkt_bad_status', 'evt_schema', 'a@example.com', 'BADSTAT1', 5000, 'bogus')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      pool.query(
        `INSERT INTO tickets (id, event_id, buyer_email, code, price_cents, status)
         VALUES ('tkt_bad_price', 'evt_schema', 'a@example.com', 'BADPRIC1', 0, 'pending')`,
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      pool.query(
        `INSERT INTO tickets (id, event_id, buyer_email, code, price_cents, status)
         VALUES ('tkt_dup_code', 'evt_schema', 'a@example.com', 'CODE0000', 5000, 'pending')`,
      ),
    ).rejects.toMatchObject({ code: "23505" });

    await expect(
      pool.query(
        `INSERT INTO payment_jobs (id, ticket_id, outcome, card_last4, run_at)
         VALUES ('job_bad_pan', 'tkt_s0', 'confirmed', '4000000000000001', now())`,
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("computes availableSeats counting only pending + confirmed and 0 when cancelled", async () => {
    await seedEvent("evt_occ", 5);
    const statuses = ["pending", "confirmed", "declined", "cancelled", "refunded"];
    for (let i = 0; i < statuses.length; i += 1) {
      await pool.query(
        `INSERT INTO tickets (id, event_id, buyer_email, code, price_cents, status)
         VALUES ($1, 'evt_occ', 'a@example.com', $2, 10000, $3)`,
        [`tkt_o${i}`, `OCC0000${i}`, statuses[i]],
      );
    }

    const occupied = await countOccupiedSeats(pool, "evt_occ");
    expect(occupied).toBe(2);
    expect(computeAvailableSeats({ status: "published", capacity: 5 }, occupied)).toBe(3);
    expect(computeAvailableSeats({ status: "cancelled", capacity: 5 }, occupied)).toBe(0);
  });

  it("rejects non-16-digit card numbers before touching DB", async () => {
    await seedEvent("evt_val", 5);
    for (const cardNumber of ["123", "", "400000000000000a", "4000 0000 0000 0001", "40000000000000012"]) {
      const res = await reserveSeat(pool, {
        eventId: "evt_val",
        userId: "usr_participant",
        buyerEmail: "participante@demo.catraca",
        cardNumber,
      });
      expect(res).toEqual({ ok: false, reason: "invalid_card" });
    }
    const tCount = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tickets");
    const jCount = await pool.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM payment_jobs");
    expect(tCount.rows[0]?.n).toBe(0);
    expect(jCount.rows[0]?.n).toBe(0);
  });

  it("reserves pending ticket for participant and partner channels without storing full PAN", async () => {
    await seedEvent("evt_pan", 5, "published", 10_000);
    const pan1 = "4000000000000001";
    const pan4 = "4000000000000004";

    const part = await reserveSeat(pool, {
      eventId: "evt_pan",
      userId: "usr_participant",
      buyerEmail: "participante@demo.catraca",
      cardNumber: pan1,
    });
    const partner = await reserveSeat(pool, {
      eventId: "evt_pan",
      userId: null,
      buyerEmail: "parceiro@example.com",
      cardNumber: pan4,
    });

    expect(part.ok).toBe(true);
    expect(partner.ok).toBe(true);
    if (!part.ok || !partner.ok) return;

    expect(part.ticket.status).toBe("pending");
    expect(part.ticket.userId).toBe("usr_participant");
    expect(part.ticket.priceCents).toBe(10_000);
    expect(part.ticket.code).toMatch(/^[2-9A-HJ-NP-Y]{8}$/);
    expect(partner.ticket.userId).toBeNull();
    expect(partner.ticket.code).not.toBe(part.ticket.code);

    const jobs = await pool.query<{
      ticket_id: string;
      outcome: string;
      card_last4: string;
      done_at: Date | null;
      run_after_create: boolean;
    }>(
      `SELECT ticket_id, outcome, card_last4, done_at, (run_at >= created_at) AS run_after_create
       FROM payment_jobs
       ORDER BY created_at ASC`,
    );
    expect(jobs.rows).toHaveLength(2);
    expect(jobs.rows[0]).toMatchObject({
      ticket_id: part.ticket.id,
      outcome: "confirmed",
      card_last4: "0001",
      done_at: null,
      run_after_create: true,
    });
    expect(jobs.rows[1]).toMatchObject({
      ticket_id: partner.ticket.id,
      outcome: "declined",
      card_last4: "0004",
      done_at: null,
      run_after_create: true,
    });

    const dump = JSON.stringify([
      (await pool.query("SELECT * FROM tickets")).rows,
      (await pool.query("SELECT * FROM payment_jobs")).rows,
    ]);
    expect(dump).not.toContain(pan1);
    expect(dump).not.toContain(pan4);
  });

  it("enforces exact 5 accepted and 25 sold_out across 3 rounds of 30 concurrent calls", async () => {
    for (let round = 1; round <= 3; round += 1) {
      const eventId = `evt_burst_${round}`;
      await seedEvent(eventId, 5, "published", 1000);

      const results = await Promise.all(
        Array.from({ length: 30 }, (_, idx) =>
          reserveSeat(pool, {
            eventId,
            userId: "usr_participant",
            buyerEmail: `carga${idx}@example.com`,
            cardNumber: "4000000000000001",
          }),
        ),
      );

      const accepted = results.filter((r) => r.ok);
      const soldOut = results.filter((r) => !r.ok && r.reason === "sold_out");
      expect(accepted).toHaveLength(5);
      expect(soldOut).toHaveLength(25);

      const occupied = await countOccupiedSeats(pool, eventId);
      expect(occupied).toBe(5);
    }
  });

  it("serializes concurrent purchases against updateCapacity without violating capacity", async () => {
    for (let round = 1; round <= 5; round += 1) {
      const eventId = `evt_race_${round}`;
      await seedEvent(eventId, 10, "published", 2000);

      const purchasePromises = Array.from({ length: 15 }, () =>
        reserveSeat(pool, {
          eventId,
          userId: "usr_participant",
          buyerEmail: "participante@demo.catraca",
          cardNumber: "4000000000000001",
        }),
      );
      const reducePromise = updateCapacity(pool, {
        eventId,
        organizerId: "usr_orga",
        capacity: 3,
      });

      const [, reduceRes] = await Promise.all([
        Promise.all(purchasePromises),
        reducePromise,
      ]);

      const ev = (
        await pool.query<{ capacity: number }>("SELECT capacity FROM events WHERE id = $1", [
          eventId,
        ])
      ).rows[0] as { capacity: number };
      const occupied = await countOccupiedSeats(pool, eventId);

      expect(occupied).toBeLessThanOrEqual(ev.capacity);
      if (reduceRes.ok) {
        expect(ev.capacity).toBe(3);
        expect(occupied).toBe(3);
      } else {
        expect(reduceRes.reason).toBe("capacity_below_occupied");
        expect(ev.capacity).toBe(10);
        expect(occupied).toBe(10);
      }
    }
  });
});
