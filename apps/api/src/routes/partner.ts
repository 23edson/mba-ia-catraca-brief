import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CARD_NUMBER_RE,
  computeAvailableSeats,
  reserveSeat,
  type TicketStatus,
} from "../domain/tickets/index.js";
import { registerPartnerAuth } from "../plugins/partner-auth.js";

const partnerPurchaseSchema = z.object({
  buyerEmail: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .email()
    .transform((v) => v.toLowerCase()),
  cardNumber: z.string().regex(CARD_NUMBER_RE),
});

type PartnerPurchaseBody = z.infer<typeof partnerPurchaseSchema>;

interface PartnerEventRow {
  id: string;
  name: string;
  starts_at: Date;
  capacity: number;
  status: "draft" | "published" | "cancelled";
  price_cents: number;
  occupied_seats: number;
}

interface PartnerTicketRow {
  id: string;
  code: string;
  event_id: string;
  status: TicketStatus;
  used_at: Date | null;
}

export default async function partnerRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    registerPartnerAuth(scope);

    scope.get("/api/partner/events", async () => {
      const res = await scope.db.query<PartnerEventRow>(
        `SELECT
           e.id,
           e.name,
           e.starts_at,
           e.capacity,
           e.status,
           e.price_cents,
           COUNT(t.id)::int AS occupied_seats
         FROM events e
         LEFT JOIN tickets t
           ON t.event_id = e.id AND t.status IN ('pending', 'confirmed')
         WHERE e.status = 'published'
         GROUP BY e.id
         ORDER BY e.starts_at ASC, e.id ASC`,
      );

      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        startsAt: r.starts_at.toISOString(),
        priceCents: r.price_cents,
        availableSeats: computeAvailableSeats(r, r.occupied_seats),
      }));
    });

    scope.post<{ Params: { eventId: string } }>(
      "/api/partner/events/:eventId/purchases",
      {
        // ADR-003: manual Zod check in preHandler enforces 422 before 404 event lookup.
        preHandler: async (request, reply) => {
          const parsed = partnerPurchaseSchema.safeParse(request.body);
          if (!parsed.success) {
            return reply.code(422).send({ error: "invalid_request" });
          }
          request.body = parsed.data;
        },
      },
      async (request, reply) => {
        const { buyerEmail, cardNumber } = request.body as PartnerPurchaseBody;

        const result = await reserveSeat(scope.db, {
          eventId: request.params.eventId,
          userId: null,
          buyerEmail,
          cardNumber,
        });

        if (!result.ok) {
          if (result.reason === "invalid_card") {
            return reply.code(422).send({ error: "invalid_request" });
          }
          if (result.reason === "event_not_available") {
            return reply.code(404).send({ error: "event_not_available" });
          }
          return reply.code(409).send({ error: "sold_out" });
        }

        return reply.code(202).send({
          ticketId: result.ticket.id,
          code: result.ticket.code,
          status: result.ticket.status,
        });
      },
    );

    scope.get<{ Params: { ticketId: string } }>(
      "/api/partner/tickets/:ticketId",
      async (request, reply) => {
        const res = await scope.db.query<PartnerTicketRow>(
          `SELECT id, code, event_id, status, used_at
           FROM tickets
           WHERE id = $1
           LIMIT 1`,
          [request.params.ticketId],
        );

        const row = res.rows[0];
        if (!row) {
          return reply.code(404).send({ error: "ticket_not_found" });
        }

        return {
          ticketId: row.id,
          code: row.code,
          eventId: row.event_id,
          status: row.status,
          checkedIn: row.used_at !== null,
        };
      },
    );
  });
}
