import type pg from "pg";
import type { EventRow } from "../events/owned-event.js";

export interface EventPatchFields {
  name?: string;
  startsAt?: string;
  location?: string;
  priceCents?: number;
}

export interface UpdateCapacityInput {
  eventId: string;
  organizerId: string;
  capacity: number;
  patch?: EventPatchFields;
}

export type UpdateCapacityResult =
  | { ok: true; event: EventRow }
  | {
      ok: false;
      reason: "not_found" | "event_cancelled" | "stale_start" | "capacity_below_occupied";
    };

export async function updateCapacity(
  pool: pg.Pool,
  input: UpdateCapacityInput,
): Promise<UpdateCapacityResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // ADR-001 & R13: lock owned event row first so concurrent reservations cannot violate capacity.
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
      return { ok: false, reason: "event_cancelled" };
    }

    if (input.patch?.startsAt !== undefined) {
      const futureRes = await client.query<{ ok: boolean }>(
        "SELECT ($1::timestamptz > now()) AS ok",
        [input.patch.startsAt],
      );
      if (!futureRes.rows[0]?.ok) {
        await client.query("ROLLBACK");
        return { ok: false, reason: "stale_start" };
      }
    }

    const occRes = await client.query<{ occupied: number }>(
      `SELECT COUNT(*)::int AS occupied
       FROM tickets
       WHERE event_id = $1 AND status IN ('pending', 'confirmed')`,
      [event.id],
    );
    const occupied = occRes.rows[0]?.occupied ?? 0;
    if (input.capacity < occupied) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "capacity_below_occupied" };
    }

    const params: unknown[] = [event.id, input.capacity];
    const sets: string[] = ["capacity = $2"];
    const addField = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.patch?.name !== undefined) addField("name", input.patch.name);
    if (input.patch?.location !== undefined) addField("location", input.patch.location);
    if (input.patch?.priceCents !== undefined) addField("price_cents", input.patch.priceCents);
    if (input.patch?.startsAt !== undefined) addField("starts_at", input.patch.startsAt);

    const updatedRes = await client.query<EventRow>(
      `UPDATE events SET ${sets.join(", ")}, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      params,
    );

    await client.query("COMMIT");
    return { ok: true, event: updatedRes.rows[0] as EventRow };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
