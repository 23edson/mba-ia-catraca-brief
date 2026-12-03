import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  EVENT_NOT_FOUND,
  findOwnedEventOr404,
} from "../domain/events/owned-event.js";
import {
  type CheckInFailureReason,
  checkInTicket,
  computeAvailableSeats,
} from "../domain/tickets/index.js";
import { registerOrganizerScope } from "../plugins/session-auth.js";

const checkInSchema = z.object({
  code: z
    .string({
      required_error: "Código do ingresso é obrigatório.",
      invalid_type_error: "Código do ingresso inválido.",
    })
    .trim()
    .min(1, "Informe o código do ingresso.")
    .max(64, "Código do ingresso inválido.")
    .transform((v) => v.toUpperCase()),
});

const CHECK_IN_ERRORS: Record<
  Exclude<CheckInFailureReason, "event_not_found">,
  { status: 404 | 409; error: string; message: string }
> = {
  ticket_invalid: {
    status: 404,
    error: "ticket_invalid",
    message: "Ingresso inválido para este evento",
  },
  event_cancelled: {
    status: 409,
    error: "event_cancelled",
    message: "Evento cancelado",
  },
  ticket_not_confirmed: {
    status: 409,
    error: "ticket_not_confirmed",
    message: "Ingresso não confirmado",
  },
  ticket_already_used: {
    status: 409,
    error: "ticket_already_used",
    message: "Ingresso já utilizado",
  },
};

interface DashboardAggRow {
  confirmed_count: number;
  pending_count: number;
  checked_in_count: number;
  revenue_cents: number;
  refunded_count: number;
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

export default async function organizerEventCheckinRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(async (scope) => {
    registerOrganizerScope(scope);

    scope.setErrorHandler((error, _request, reply) => {
      if (isParserError(error)) {
        return invalid(reply, "Corpo da requisição inválido.");
      }
      scope.log.error(error);
      return reply.code(500).send({ error: "internal_error" });
    });

    scope.post<{ Params: { id: string } }>(
      "/api/organizer/events/:id/check-in",
      async (request, reply) => {
        if (!(await findOwnedEventOr404(request, reply))) return reply;

        const parsed = checkInSchema.safeParse(request.body);
        if (!parsed.success) {
          return invalid(
            reply,
            parsed.error.issues[0]?.message ?? "Código do ingresso inválido.",
          );
        }

        const res = await checkInTicket(scope.db, {
          eventId: request.params.id,
          organizerId: request.user?.id ?? "",
          code: parsed.data.code,
        });

        if (!res.ok) {
          if (res.reason === "event_not_found") {
            return reply.code(404).send(EVENT_NOT_FOUND);
          }
          const mapped = CHECK_IN_ERRORS[res.reason];
          return reply.code(mapped.status).send({
            error: mapped.error,
            message: mapped.message,
          });
        }

        return reply.code(200).send({
          admitted: true,
          code: res.code,
          message: "Entrada liberada",
          usedAt: res.usedAt.toISOString(),
        });
      },
    );

    scope.get<{ Params: { id: string } }>(
      "/api/organizer/events/:id/dashboard",
      async (request, reply) => {
        const event = await findOwnedEventOr404(request, reply);
        if (!event) return reply;

        const aggRes = await scope.db.query<DashboardAggRow>(
          `SELECT
             COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed_count,
             COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
             COUNT(*) FILTER (WHERE status = 'confirmed' AND used_at IS NOT NULL)::int AS checked_in_count,
             COALESCE(SUM(price_cents) FILTER (WHERE status = 'confirmed'), 0)::int AS revenue_cents,
             COUNT(*) FILTER (WHERE status = 'refunded')::int AS refunded_count
           FROM tickets
           WHERE event_id = $1`,
          [event.id],
        );

        const row = aggRes.rows[0] ?? {
          confirmed_count: 0,
          pending_count: 0,
          checked_in_count: 0,
          revenue_cents: 0,
          refunded_count: 0,
        };

        return reply.code(200).send({
          eventId: event.id,
          eventStatus: event.status,
          confirmedCount: row.confirmed_count,
          pendingCount: row.pending_count,
          checkedInCount: row.checked_in_count,
          availableSeats: computeAvailableSeats(
            event,
            row.confirmed_count + row.pending_count,
          ),
          revenueCents: row.revenue_cents,
          refundedCount: row.refunded_count,
        });
      },
    );
  });
}
