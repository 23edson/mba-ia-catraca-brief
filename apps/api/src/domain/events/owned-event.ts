import type { FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";

export interface EventRow {
  id: string;
  organizer_id: string;
  name: string;
  starts_at: Date;
  location: string;
  capacity: number;
  price_cents: number;
  status: "draft" | "published" | "cancelled";
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export const EVENT_NOT_FOUND = {
  error: "event_not_found",
  message: "Evento não encontrado.",
} as const;

export function toEventJson(row: EventRow) {
  return {
    id: row.id,
    name: row.name,
    startsAt: row.starts_at.toISOString(),
    location: row.location,
    capacity: row.capacity,
    priceCents: row.price_cents,
    status: row.status,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

// R13: the only owner-filtered lookup; foreign and missing ids are indistinguishable.
export async function findOwnedEvent(
  db: { query: pg.Pool["query"] },
  eventId: string,
  organizerId: string,
): Promise<EventRow | null> {
  const res = await db.query<EventRow>(
    "SELECT * FROM events WHERE id = $1 AND organizer_id = $2",
    [eventId, organizerId],
  );
  return res.rows[0] ?? null;
}

export async function findOwnedEventOr404(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
): Promise<EventRow | null> {
  const user = request.user;
  const row = user
    ? await findOwnedEvent(request.server.db, request.params.id, user.id)
    : null;
  if (!row) {
    reply.code(404).send(EVENT_NOT_FOUND);
    return null;
  }
  return row;
}
