import type { FastifyInstance } from "fastify";
import {
  EVENT_NOT_FOUND,
  findOwnedEventOr404,
  toEventJson,
} from "../domain/events/owned-event.js";
import { cancelEvent } from "../domain/tickets/cancel-event.js";
import { computeAvailableSeats } from "../domain/tickets/index.js";
import { registerOrganizerScope } from "../plugins/session-auth.js";

const EVENT_NOT_PUBLISHED = {
  error: "event_not_published",
  message: "Apenas eventos publicados podem ser cancelados.",
} as const;

const EVENT_ALREADY_CANCELLED = {
  error: "event_cancelled",
  message: "Evento já está cancelado.",
} as const;

function isParserError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return (
    error instanceof SyntaxError ||
    (typeof code === "string" && code.startsWith("FST_ERR_CTP_"))
  );
}

export default async function organizerEventCancelRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(async (scope) => {
    registerOrganizerScope(scope);

    // Tolerate empty application/json bodies while still rejecting malformed JSON with 422 after auth.
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "string" },
      (_req, body, done) => {
        const raw = typeof body === "string" ? body.trim() : "";
        if (!raw) {
          done(null, {});
          return;
        }
        try {
          const parsed: unknown = JSON.parse(raw);
          if (
            typeof parsed !== "object" ||
            parsed === null ||
            Array.isArray(parsed)
          ) {
            done(new SyntaxError("Expected JSON object"));
            return;
          }
          done(null, parsed);
        } catch (err) {
          done(err as Error);
        }
      },
    );

    scope.setErrorHandler((error, _request, reply) => {
      if (isParserError(error)) {
        return reply.code(422).send({
          error: "invalid_request",
          message: "Corpo da requisição inválido.",
        });
      }
      scope.log.error(error);
      return reply.code(500).send({ error: "internal_error" });
    });

    scope.post<{ Params: { id: string } }>(
      "/api/organizer/events/:id/cancel",
      async (request, reply) => {
        if (!(await findOwnedEventOr404(request, reply))) return reply;

        const res = await cancelEvent(scope.db, {
          eventId: request.params.id,
          organizerId: request.user?.id ?? "",
        });

        if (!res.ok) {
          if (res.reason === "not_found") {
            return reply.code(404).send(EVENT_NOT_FOUND);
          }
          if (res.reason === "event_not_published") {
            return reply.code(409).send(EVENT_NOT_PUBLISHED);
          }
          return reply.code(409).send(EVENT_ALREADY_CANCELLED);
        }

        return reply.code(200).send({
          ...toEventJson(res.event),
          availableSeats: computeAvailableSeats(res.event, 0),
          refundedTickets: res.refundedCount,
          cancelledTickets: res.cancelledCount,
        });
      },
    );
  });
}
