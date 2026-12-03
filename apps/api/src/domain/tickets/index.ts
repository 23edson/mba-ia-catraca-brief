import type pg from "pg";
import type { EventRow } from "../events/owned-event.js";

export type TicketStatus =
  | "pending"
  | "confirmed"
  | "declined"
  | "cancelled"
  | "refunded";

export interface TicketRow {
  id: string;
  event_id: string;
  user_id: string | null;
  buyer_email: string;
  code: string;
  price_cents: number;
  status: TicketStatus;
  used_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// R05: available seats are capacity - (pending + confirmed), or 0 for cancelled events.
export function computeAvailableSeats(
  event: Pick<EventRow, "status" | "capacity">,
  occupiedSeats: number,
): number {
  if (event.status === "cancelled") {
    return 0;
  }
  return event.capacity - occupiedSeats;
}

export async function countOccupiedSeats(
  db: { query: pg.Pool["query"] },
  eventId: string,
): Promise<number> {
  const res = await db.query<{ occupied: number }>(
    `SELECT COUNT(*)::int AS occupied
     FROM tickets
     WHERE event_id = $1 AND status IN ('pending', 'confirmed')`,
    [eventId],
  );
  return res.rows[0]?.occupied ?? 0;
}

export {
  type CheckInFailureReason,
  type CheckInInput,
  type CheckInResult,
  checkInTicket,
} from "./check-in.js";
export {
  CARD_NUMBER_RE,
  generateTicketCode,
  type ReservedTicket,
  type ReserveSeatInput,
  type ReserveSeatResult,
  reserveSeat,
} from "./reserve-seat.js";
export {
  type EventPatchFields,
  type UpdateCapacityInput,
  type UpdateCapacityResult,
  updateCapacity,
} from "./update-capacity.js";
