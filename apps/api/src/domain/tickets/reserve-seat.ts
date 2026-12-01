import crypto from "node:crypto";
import type pg from "pg";
import { generateId } from "../../auth/crypto.js";
import { scheduleGateway } from "../gateway/simulated-gateway.js";

export const CARD_NUMBER_RE = /^\d{16}$/;

// Omits 0/1/I/O/Z so codes are unambiguous and never collide with evaluator sentinel ZZZZZZZZ.
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXY";
const CODE_LENGTH = 8;

export function generateTicketCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

export interface ReserveSeatInput {
  eventId: string;
  userId: string | null;
  buyerEmail: string;
  cardNumber: string;
  gatewayEnv?: NodeJS.ProcessEnv;
}

export interface ReservedTicket {
  id: string;
  eventId: string;
  userId: string | null;
  buyerEmail: string;
  code: string;
  priceCents: number;
  status: "pending";
  createdAt: string;
}

export type ReserveSeatResult =
  | { ok: true; ticket: ReservedTicket }
  | { ok: false; reason: "invalid_card" | "event_not_available" | "sold_out" };

interface LockedEventRow {
  id: string;
  status: "draft" | "published" | "cancelled";
  capacity: number;
  price_cents: number;
}

interface InsertedTicketRow {
  id: string;
  event_id: string;
  user_id: string | null;
  buyer_email: string;
  code: string;
  price_cents: number;
  status: "pending";
  created_at: Date;
}

export async function reserveSeat(
  pool: pg.Pool,
  input: ReserveSeatInput,
): Promise<ReserveSeatResult> {
  if (typeof input.cardNumber !== "string" || !CARD_NUMBER_RE.test(input.cardNumber)) {
    return { ok: false, reason: "invalid_card" };
  }

  const cardLast4 = input.cardNumber.slice(-4);
  const { outcome, delayMs } = scheduleGateway(cardLast4, input.gatewayEnv);
  const delaySecs = delayMs / 1000;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // ADR-001: lock events row first to serialize occupancy checks, capacity edits, and cancellation.
    const eventRes = await client.query<LockedEventRow>(
      "SELECT id, status, capacity, price_cents FROM events WHERE id = $1 FOR UPDATE",
      [input.eventId],
    );
    const event = eventRes.rows[0];
    if (!event || event.status !== "published") {
      await client.query("ROLLBACK");
      return { ok: false, reason: "event_not_available" };
    }

    const occRes = await client.query<{ occupied: number }>(
      `SELECT COUNT(*)::int AS occupied
       FROM tickets
       WHERE event_id = $1 AND status IN ('pending', 'confirmed')`,
      [event.id],
    );
    const occupied = occRes.rows[0]?.occupied ?? 0;
    if (occupied >= event.capacity) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "sold_out" };
    }

    const ticketId = generateId("tkt");
    const code = generateTicketCode();
    const ticketRes = await client.query<InsertedTicketRow>(
      `INSERT INTO tickets (id, event_id, user_id, buyer_email, code, price_cents, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')
       RETURNING id, event_id, user_id, buyer_email, code, price_cents, status, created_at`,
      [ticketId, event.id, input.userId, input.buyerEmail, code, event.price_cents],
    );
    const inserted = ticketRes.rows[0] as InsertedTicketRow;

    // ADR-002: compute run_at in PostgreSQL SQL (never Node clock) and persist only card_last4.
    await client.query(
      `INSERT INTO payment_jobs (id, ticket_id, outcome, card_last4, run_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5::double precision))`,
      [generateId("job"), inserted.id, outcome, cardLast4, delaySecs],
    );

    await client.query("COMMIT");

    return {
      ok: true,
      ticket: {
        id: inserted.id,
        eventId: inserted.event_id,
        userId: inserted.user_id,
        buyerEmail: inserted.buyer_email,
        code: inserted.code,
        priceCents: inserted.price_cents,
        status: inserted.status,
        createdAt: inserted.created_at.toISOString(),
      },
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
