import type pg from "pg";
import type { EventRow } from "../events/owned-event.js";
import type { TicketStatus } from "./index.js";

export interface CheckInInput {
  eventId: string;
  organizerId: string;
  code: string;
}

export type CheckInFailureReason =
  | "event_not_found"
  | "ticket_invalid"
  | "event_cancelled"
  | "ticket_not_confirmed"
  | "ticket_already_used";

export type CheckInResult =
  | {
      ok: true;
      code: string;
      usedAt: Date;
    }
  | {
      ok: false;
      reason: CheckInFailureReason;
    };

interface TicketCheckRow {
  id: string;
  status: TicketStatus;
  used_at: Date | null;
}

export async function checkInTicket(
  pool: pg.Pool,
  input: CheckInInput,
): Promise<CheckInResult> {
  const normalizedCode = input.code.trim().toUpperCase();
  if (!normalizedCode) {
    return { ok: false, reason: "ticket_invalid" };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // ADR-001 & R13: lock owned event row first (global order events -> payment_jobs -> tickets).
    const eventRes = await client.query<EventRow>(
      "SELECT * FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE",
      [input.eventId, input.organizerId],
    );
    const event = eventRes.rows[0];
    if (!event) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "event_not_found" };
    }

    // R10 step 1: unknown code or code from another event precedes cancelled-event check.
    const ticketRes = await client.query<TicketCheckRow>(
      `SELECT id, status, used_at
       FROM tickets
       WHERE code = $1 AND event_id = $2
       FOR UPDATE`,
      [normalizedCode, event.id],
    );
    const ticket = ticketRes.rows[0];
    if (!ticket) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "ticket_invalid" };
    }

    // R10 step 2: cancelled event.
    if (event.status === "cancelled") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "event_cancelled" };
    }

    // R10 step 3: non-confirmed ticket (pending, declined, cancelled, refunded).
    if (ticket.status !== "confirmed") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "ticket_not_confirmed" };
    }

    // R10 step 4: already checked in.
    if (ticket.used_at !== null) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "ticket_already_used" };
    }

    // R10 step 5: atomic conditional admission.
    const updateRes = await client.query<{ used_at: Date }>(
      `UPDATE tickets
       SET used_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'confirmed' AND used_at IS NULL
       RETURNING used_at`,
      [ticket.id],
    );
    if (updateRes.rowCount !== 1 || !updateRes.rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "ticket_already_used" };
    }

    await client.query("COMMIT");
    return {
      ok: true,
      code: normalizedCode,
      usedAt: updateRes.rows[0].used_at,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
