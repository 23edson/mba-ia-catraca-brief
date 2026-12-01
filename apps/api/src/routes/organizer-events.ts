import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { generateId } from "../auth/crypto.js";
import {
  EVENT_NOT_FOUND,
  type EventRow,
  findOwnedEvent,
  findOwnedEventOr404,
  toEventJson,
} from "../domain/events/owned-event.js";
import { updateCapacity } from "../domain/tickets/index.js";
import { registerOrganizerScope } from "../plugins/session-auth.js";

const futureIso = z
  .string({ required_error: "Data de início é obrigatória." })
  .datetime({ offset: true, message: "Data de início inválida." })
  .refine((v) => Date.parse(v) > Date.now(), "A data de início deve ser futura.");
const name = z
  .string({ required_error: "Nome é obrigatório." })
  .trim()
  .min(1, "Nome é obrigatório.")
  .max(120, "Nome deve ter no máximo 120 caracteres.");
const location = z
  .string({ required_error: "Local é obrigatório." })
  .trim()
  .min(1, "Local é obrigatório.")
  .max(200, "Local deve ter no máximo 200 caracteres.");
const capacity = z
  .number({ required_error: "Lotação é obrigatória.", invalid_type_error: "Lotação inválida." })
  .int("Lotação deve ser um número inteiro.")
  .min(1, "Lotação deve ser de pelo menos 1.")
  .max(1_000_000, "Lotação máxima é 1.000.000.");
const priceCents = z
  .number({ required_error: "Preço é obrigatório.", invalid_type_error: "Preço inválido." })
  .int("Preço deve ser inteiro em centavos.")
  .min(1, "Preço deve ser maior que zero.")
  .max(100_000_000, "Preço acima do máximo permitido.");

export const createSchema = z.object({
  name,
  startsAt: futureIso,
  location,
  capacity,
  priceCents,
});

export const patchSchema = z
  .object({
    name: name.optional(),
    startsAt: futureIso.optional(),
    location: location.optional(),
    capacity: capacity.optional(),
    priceCents: priceCents.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Informe ao menos um campo para alterar.");

const CANCELLED = {
  error: "event_cancelled",
  message: "Evento cancelado não pode ser alterado.",
} as const;

const CAPACITY_BELOW_OCCUPIED = {
  error: "capacity_below_occupied",
  message: "A lotação não pode ser menor que as vagas ocupadas.",
} as const;

function invalid(reply: FastifyReply, message: string) {
  return reply.code(422).send({ error: "invalid_request", message });
}

function isParserError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return error instanceof SyntaxError || (typeof code === "string" && code.startsWith("FST_ERR_CTP_"));
}

// Classifies a conditional UPDATE that matched no row (race-safe, no locks).
function replyAfterMiss(reply: FastifyReply, row: EventRow | null) {
  if (!row) return reply.code(404).send(EVENT_NOT_FOUND);
  if (row.status === "cancelled") return reply.code(409).send(CANCELLED);
  return invalid(reply, "A data de início deve ser futura.");
}

export default async function organizerEventsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(async (scope) => {
    registerOrganizerScope(scope);
    scope.setErrorHandler((error, _request, reply) => {
      if (isParserError(error)) return invalid(reply, "Corpo da requisição inválido.");
      scope.log.error(error);
      return reply.code(500).send({ error: "internal_error" });
    });

    scope.post("/api/organizer/events", async (request, reply) => {
      const parsed = createSchema.safeParse(request.body);
      if (!parsed.success) return invalid(reply, parsed.error.issues[0]?.message ?? "Dados inválidos.");
      const d = parsed.data;
      const res = await scope.db.query<EventRow>(
        `INSERT INTO events (id, organizer_id, name, starts_at, location, capacity, price_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [generateId("evt"), request.user?.id, d.name, d.startsAt, d.location, d.capacity, d.priceCents],
      );
      return reply.code(201).send(toEventJson(res.rows[0] as EventRow));
    });

    scope.get("/api/organizer/events", async (request) => {
      const res = await scope.db.query<EventRow>(
        "SELECT * FROM events WHERE organizer_id = $1 ORDER BY created_at DESC, id",
        [request.user?.id],
      );
      return { events: res.rows.map(toEventJson) };
    });

    scope.get<{ Params: { id: string } }>("/api/organizer/events/:id", async (request, reply) => {
      const row = await findOwnedEventOr404(request, reply);
      return row ? toEventJson(row) : reply;
    });

    scope.patch<{ Params: { id: string } }>("/api/organizer/events/:id", async (request, reply) => {
      if (!(await findOwnedEventOr404(request, reply))) return reply;
      const parsed = patchSchema.safeParse(request.body);
      if (!parsed.success) return invalid(reply, parsed.error.issues[0]?.message ?? "Dados inválidos.");
      const d = parsed.data;

      if (d.capacity !== undefined) {
        const res = await updateCapacity(scope.db, {
          eventId: request.params.id,
          organizerId: request.user?.id ?? "",
          capacity: d.capacity,
          patch: {
            name: d.name,
            startsAt: d.startsAt,
            location: d.location,
            priceCents: d.priceCents,
          },
        });
        if (res.ok) return toEventJson(res.event);
        if (res.reason === "not_found") return reply.code(404).send(EVENT_NOT_FOUND);
        if (res.reason === "event_cancelled") return reply.code(409).send(CANCELLED);
        if (res.reason === "stale_start") return invalid(reply, "A data de início deve ser futura.");
        return reply.code(409).send(CAPACITY_BELOW_OCCUPIED);
      }

      const params: unknown[] = [request.params.id, request.user?.id];
      const sets: string[] = [];
      const set = (col: string, value: unknown) => {
        params.push(value);
        sets.push(`${col} = $${params.length}`);
      };
      if (d.name !== undefined) set("name", d.name);
      if (d.location !== undefined) set("location", d.location);
      if (d.priceCents !== undefined) set("price_cents", d.priceCents);
      if (d.startsAt !== undefined) set("starts_at", d.startsAt);
      // Repeats the future-date rule in SQL to close the check-then-update window.
      const future = d.startsAt !== undefined ? `AND $${params.length}::timestamptz > now()` : "";

      const res = await scope.db.query<EventRow>(
        `UPDATE events SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $1 AND organizer_id = $2 AND status <> 'cancelled' ${future}
         RETURNING *`,
        params,
      );
      if (res.rows[0]) return toEventJson(res.rows[0]);
      return replyAfterMiss(reply, await findOwnedEvent(scope.db, request.params.id, request.user?.id ?? ""));
    });

    scope.post<{ Params: { id: string } }>("/api/organizer/events/:id/publish", async (request, reply) => {
      const res = await scope.db.query<EventRow>(
        `UPDATE events SET status = 'published', updated_at = now()
         WHERE id = $1 AND organizer_id = $2 AND status = 'draft' AND starts_at > now()
         RETURNING *`,
        [request.params.id, request.user?.id],
      );
      if (res.rows[0]) return toEventJson(res.rows[0]);
      const row = await findOwnedEvent(scope.db, request.params.id, request.user?.id ?? "");
      return row?.status === "published" ? toEventJson(row) : replyAfterMiss(reply, row);
    });
  });
}
