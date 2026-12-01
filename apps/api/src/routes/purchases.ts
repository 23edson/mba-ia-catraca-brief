import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  CARD_NUMBER_RE,
  reserveSeat,
  type TicketStatus,
} from "../domain/tickets/index.js";
import { requireParticipant } from "../plugins/session-auth.js";

const purchaseSchema = z.object({
  cardNumber: z
    .string({
      required_error: "Informe um número de cartão válido com 16 dígitos.",
      invalid_type_error: "Informe um número de cartão válido com 16 dígitos.",
    })
    .regex(CARD_NUMBER_RE, "Informe um número de cartão válido com 16 dígitos."),
});

interface ParticipantTicketRow {
  id: string;
  code: string;
  event_id: string;
  event_name: string;
  event_starts_at: Date;
  event_location: string;
  price_cents: number;
  status: TicketStatus;
  created_at: Date;
}

function invalid(reply: FastifyReply, message: string) {
  return reply.code(422).send({ error: "invalid_request", message });
}

function isParserError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return (
    error instanceof SyntaxError ||
    (typeof code === "string" && code.startsWith("FST_ERR_CTP_"))
  );
}

export default async function purchasesRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    if (!scope.hasRequestDecorator("user")) {
      scope.decorateRequest("user", null);
    }
    scope.addHook("onRequest", requireParticipant);

    scope.setErrorHandler((error, _request, reply) => {
      if (isParserError(error)) {
        return invalid(reply, "Corpo da requisição inválido.");
      }
      scope.log.error(error);
      return reply.code(500).send({ error: "internal_error" });
    });

    scope.post<{ Params: { id: string } }>(
      "/api/events/:id/purchases",
      async (request, reply) => {
        const parsed = purchaseSchema.safeParse(request.body);
        if (!parsed.success) {
          return invalid(
            reply,
            parsed.error.issues[0]?.message ??
              "Informe um número de cartão válido com 16 dígitos.",
          );
        }

        const user = request.user;
        if (!user) {
          return reply.code(401).send({
            error: "unauthorized",
            message: "Autenticação obrigatória.",
          });
        }

        const result = await reserveSeat(scope.db, {
          eventId: request.params.id,
          userId: user.id,
          buyerEmail: user.email,
          cardNumber: parsed.data.cardNumber,
        });

        if (!result.ok) {
          if (result.reason === "invalid_card") {
            return invalid(reply, "Informe um número de cartão válido com 16 dígitos.");
          }
          if (result.reason === "event_not_available") {
            return reply.code(404).send({
              error: "event_not_available",
              message: "Evento indisponível para compra.",
            });
          }
          return reply.code(409).send({
            error: "sold_out",
            message: "Ingressos esgotados.",
          });
        }

        return reply.code(202).send({
          ticketId: result.ticket.id,
          code: result.ticket.code,
          eventId: result.ticket.eventId,
          priceCents: result.ticket.priceCents,
          status: result.ticket.status,
          createdAt: result.ticket.createdAt,
        });
      },
    );

    scope.get("/api/me/tickets", async (request) => {
      const res = await scope.db.query<ParticipantTicketRow>(
        `SELECT
           t.id,
           t.code,
           t.event_id,
           e.name AS event_name,
           e.starts_at AS event_starts_at,
           e.location AS event_location,
           t.price_cents,
           t.status,
           t.created_at
         FROM tickets t
         JOIN events e ON e.id = t.event_id
         WHERE t.user_id = $1
         ORDER BY t.created_at DESC, t.id DESC`,
        [request.user?.id],
      );

      return {
        tickets: res.rows.map((r) => ({
          ticketId: r.id,
          code: r.code,
          eventId: r.event_id,
          eventName: r.event_name,
          eventStartsAt: r.event_starts_at.toISOString(),
          eventLocation: r.event_location,
          priceCents: r.price_cents,
          status: r.status,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  });
}
