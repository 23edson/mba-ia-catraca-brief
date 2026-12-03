import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../config.js";
import { runMigrations } from "../../db/migrate.js";
import { createPool } from "../../db/pool.js";
import { runSeed } from "../../db/seed.js";
import { isoInDays, PARTICIPANT } from "../../test-helpers.js";
import { checkInTicket } from "./check-in.js";

const pool = createPool(loadConfig().databaseUrl);

async function insertEvent(
  id: string,
  opts: {
    organizerId?: string;
    status?: "draft" | "published" | "cancelled";
  } = {},
) {
  await pool.query(
    `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents, status, cancelled_at)
     VALUES ($1, $2, $3, $4, 'Bar do Zé', 10, 10000, $5, $6)`,
    [
      id,
      opts.organizerId ?? "usr_orga",
      `Evento ${id}`,
      isoInDays(7),
      opts.status ?? "published",
      opts.status === "cancelled" ? new Date() : null,
    ],
  );
}

async function insertTicket(
  id: string,
  eventId: string,
  code: string,
  status: "pending" | "confirmed" | "declined" | "cancelled" | "refunded",
  opts: { usedAt?: Date | null; userId?: string | null } = {},
) {
  await pool.query(
    `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status, used_at)
     VALUES ($1, $2, $3, $4, $5, 10000, $6, $7)`,
    [
      id,
      eventId,
      opts.userId === undefined ? "usr_participant" : opts.userId,
      PARTICIPANT,
      code,
      status,
      opts.usedAt ?? null,
    ],
  );
}

describe("domain/tickets/check-in", () => {
  beforeAll(() => runMigrations(pool));
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE payment_jobs, tickets, events, sessions, users, partner_api_keys CASCADE",
    );
    await runSeed(pool);
  });
  afterAll(() => pool.end());

  it("enforces exact R10 5-step precedence and normalizes code", async () => {
    await insertEvent("evt_e1", { organizerId: "usr_orga", status: "published" });
    await insertEvent("evt_e2", { organizerId: "usr_orgb", status: "published" });
    await insertEvent("evt_e3", { organizerId: "usr_orga", status: "cancelled" });

    await insertTicket("tkt_c1", "evt_e1", "C1VALID1", "confirmed");
    await insertTicket("tkt_c2", "evt_e1", "C2DECLN1", "declined", { userId: null });
    await insertTicket("tkt_p1", "evt_e1", "PEND0001", "pending");
    await insertTicket("tkt_c3", "evt_e2", "C3OTHER1", "confirmed");
    await insertTicket("tkt_c6", "evt_e3", "C6REFND1", "refunded");

    // Step 1: unknown or other-event code (precedes cancelled check even on evt_e3).
    expect(
      await checkInTicket(pool, { eventId: "evt_e1", organizerId: "usr_orga", code: "ZZZZZZZZ" }),
    ).toEqual({ ok: false, reason: "ticket_invalid" });
    expect(
      await checkInTicket(pool, { eventId: "evt_e1", organizerId: "usr_orga", code: "C3OTHER1" }),
    ).toEqual({ ok: false, reason: "ticket_invalid" });
    expect(
      await checkInTicket(pool, { eventId: "evt_e3", organizerId: "usr_orga", code: "ZZZZZZZZ" }),
    ).toEqual({ ok: false, reason: "ticket_invalid" });

    // Step 2: ticket belongs to cancelled event (precedes non-confirmed check).
    expect(
      await checkInTicket(pool, { eventId: "evt_e3", organizerId: "usr_orga", code: "C6REFND1" }),
    ).toEqual({ ok: false, reason: "event_cancelled" });

    // Step 3: non-confirmed tickets.
    expect(
      await checkInTicket(pool, { eventId: "evt_e1", organizerId: "usr_orga", code: "C2DECLN1" }),
    ).toEqual({ ok: false, reason: "ticket_not_confirmed" });
    expect(
      await checkInTicket(pool, { eventId: "evt_e1", organizerId: "usr_orga", code: "PEND0001" }),
    ).toEqual({ ok: false, reason: "ticket_not_confirmed" });

    // Step 5: valid confirmed unused ticket (trimmed + lowercased input).
    const okRes = await checkInTicket(pool, {
      eventId: "evt_e1",
      organizerId: "usr_orga",
      code: "  c1valid1  ",
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.code).toBe("C1VALID1");
      expect(okRes.usedAt).toBeInstanceOf(Date);
    }

    // Step 4: already checked-in ticket.
    expect(
      await checkInTicket(pool, { eventId: "evt_e1", organizerId: "usr_orga", code: "C1VALID1" }),
    ).toEqual({ ok: false, reason: "ticket_already_used" });
  });

  it("rejects foreign organizer with event_not_found without touching ticket", async () => {
    await insertEvent("evt_e1", { organizerId: "usr_orga", status: "published" });
    await insertTicket("tkt_c1", "evt_e1", "C1VALID1", "confirmed");

    const res = await checkInTicket(pool, {
      eventId: "evt_e1",
      organizerId: "usr_orgb",
      code: "C1VALID1",
    });
    expect(res).toEqual({ ok: false, reason: "event_not_found" });

    const dbRes = await pool.query<{ used_at: Date | null }>(
      "SELECT used_at FROM tickets WHERE id = 'tkt_c1'",
    );
    expect(dbRes.rows[0]?.used_at).toBeNull();
  });

  it("admits concurrent duplicate check-ins for the same valid ticket exactly once", async () => {
    await insertEvent("evt_conc", { organizerId: "usr_orga", status: "published" });
    await insertTicket("tkt_conc", "evt_conc", "CONC0001", "confirmed");

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        checkInTicket(pool, {
          eventId: "evt_conc",
          organizerId: "usr_orga",
          code: "CONC0001",
        }),
      ),
    );

    const admitted = results.filter((r) => r.ok);
    const alreadyUsed = results.filter((r) => !r.ok && r.reason === "ticket_already_used");
    expect(admitted).toHaveLength(1);
    expect(alreadyUsed).toHaveLength(9);
  });
});
