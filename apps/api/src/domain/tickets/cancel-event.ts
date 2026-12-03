import type pg from "pg";
import type { EventRow } from "../events/owned-event.js";

export interface CancelEventInput {
  eventId: string;
  organizerId: string;
}

export type CancelEventResult =
  | {
      ok: true;
      event: EventRow;
      refundedCount: number;
      cancelledCount: number;
    }
  | {
      ok: false;
      reason: "not_found" | "event_not_published" | "event_already_cancelled";
    };

export async function cancelEvent(
  pool: pg.Pool,
  input: CancelEventInput,
): Promise<CancelEventResult> {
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
      return { ok: false, reason: "not_found" };
    }
    if (event.status === "cancelled") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "event_already_cancelled" };
    }
    if (event.status !== "published") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "event_not_published" };
    }

    const updatedEventRes = await client.query<EventRow>(
      `UPDATE events
       SET status = 'cancelled', cancelled_at = now(), updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [event.id],
    );

    // ADR-002: never touch payment_jobs here; lock tickets in C-collated id ASC order matching poller.
    const ticketsRes = await client.query<{ status: "refunded" | "cancelled" }>(
      `WITH locked_tickets AS MATERIALIZED (
         SELECT id
         FROM tickets
         WHERE event_id = $1
           AND status IN ('confirmed', 'pending')
         ORDER BY id COLLATE "C" ASC
         FOR UPDATE
       )
       UPDATE tickets AS t
       SET status = CASE t.status
             WHEN 'confirmed' THEN 'refunded'
             WHEN 'pending' THEN 'cancelled'
             ELSE t.status
           END,
           updated_at = now()
       FROM locked_tickets AS lt
       WHERE t.id = lt.id
         AND t.status IN ('confirmed', 'pending')
       RETURNING t.status`,
      [event.id],
    );

    await client.query("COMMIT");

    let refundedCount = 0;
    let cancelledCount = 0;
    for (const row of ticketsRes.rows) {
      if (row.status === "refunded") refundedCount += 1;
      else if (row.status === "cancelled") cancelledCount += 1;
    }

    return {
      ok: true,
      event: updatedEventRes.rows[0] as EventRow,
      refundedCount,
      cancelledCount,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
