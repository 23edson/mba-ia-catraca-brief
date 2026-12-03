# Technical Specification: F05 — Cancelamento de Eventos e Estorno Assíncrono

**Feature ID:** `F05` · **Wave:** `4` (parallel with `F04`) · **Complexity:** `medium`  
**Binding ADRs:** [ADR-001](../decisions/ADR-001-concorrencia-reserva-vagas-r07.md), [ADR-002](../decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md), [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Implements irreversible organizer event cancellation (`R02`, `R04`, `R05`, `R11`, `R13`) across the transactional write boundary (`apps/api/src/domain/tickets/cancel-event.ts`), the organizer HTTP API (`POST /api/organizer/events/:id/cancel` in `apps/api/src/routes/organizer-event-cancel.ts`), the per-event management page (`apps/web/src/pages/EventManagePage.tsx` + `apps/web/src/api.ts`), and the default-mode E2E regression step (`scripts/e2e/steps/50-cancellation.sh`). Also enforces deterministic ascending `tickets.id` row-lock ordering across batch cancellation and `apps/api/src/domain/tickets/payment-poller.ts` so concurrent multi-ticket cancellation bursts against an active poller never trigger intra-table PostgreSQL `40P01` deadlocks.

### Why
Under `R11`, cancelling a `published` event must immediately remove it from sales channels, block edits/republication/purchases, transition `confirmed` tickets to `refunded` and `pending` tickets to `cancelled` within `≤ 10 s`, and guarantee that late gateway responses (such as slow `0003` cards resolving after `30–40 s`) never overwrite `cancelled` or `refunded` statuses. Because `F05` runs in Wave 4 concurrently with `F04` (`f04-api-parceiros`), all database migrations already exist on `main` (`002_events.sql` and `003_tickets_and_payment_jobs.sql`), and `F05` isolates its backend route and domain write logic in dedicated files without touching `reserve-seat.ts` or `domain/tickets/index.ts`.

### Scope

**Included:**
- Transactional cancellation function `cancelEvent` in `apps/api/src/domain/tickets/cancel-event.ts` (whitelisted by `scripts/check-guards.mjs`), acquiring `SELECT * FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE`, marking `events.status = 'cancelled'` and `cancelled_at = now()`, and batch-transitioning `confirmed → refunded` and `pending → cancelled` across all channels (`user_id IS NOT NULL` and `user_id IS NULL`) without touching `payment_jobs` (`ADR-001`, `ADR-002`).
- Deterministic intra-table row-lock ordering (`ORDER BY id ASC FOR UPDATE` in `cancel-event.ts` and `ticket_id ASC` iteration in `payment-poller.ts`) eliminating multi-row `tickets` `40P01` deadlocks alongside the table lock hierarchy `events → payment_jobs → tickets`.
- Autoloaded route module `apps/api/src/routes/organizer-event-cancel.ts` exposing `POST /api/organizer/events/:id/cancel` under `registerOrganizerScope` and `findOwnedEventOr404` (`R13`), returning `200` with the cancelled event payload including `availableSeats: 0`, `refundedTickets`, and `cancelledTickets`.
- Frontend cancellation API helper (`cancelEvent` in `apps/web/src/api.ts`) and inline two-step confirmation control (`"Cancelar evento"` → `"Confirmar cancelamento"` / `"Voltar"`) on `apps/web/src/pages/EventManagePage.tsx` for `published` events, locking the form and displaying status `Cancelado` immediately on completion.
- Automated unit/integration/concurrency/deadlock test suites (`cancel-event.test.ts`, `organizer-event-cancel.test.ts`) and live default-mode E2E step `scripts/e2e/steps/50-cancellation.sh`.

**Excluded (owned by other features):**
- Zero SQL schema migrations (all `events`, `tickets`, and `payment_jobs` columns, `CHECK` constraints, and indexes were delivered in `F02` and `F03`).
- Partner API routes `/api/partner/*` (`F04`, delivered in parallel in Wave 4; cross-wave Partner API + cancellation convergence `AC-F06-4` is verified in `F06` once both Wave 4 PRs merge).
- Ticket check-in (`check-in.ts`, `R10`) and organizer event dashboard (`R12`, `Estornados` counter) on `/organizador/eventos/:id` (`F06`).

### Assumptions & Project Conventions
- **Zero new npm dependencies (Ponytail):** Uses existing Fastify 5, `pg` 8, React 19, and Vitest.
- **Wave 4 zero-conflict discipline:** `F05` does not edit `apps/api/src/domain/tickets/reserve-seat.ts`, `apps/api/src/domain/tickets/index.ts`, `apps/api/src/routes/organizer-events.ts`, or `AGENTS.md`. The only expected merge conflict with `F04` is `docs/prd_progress.json`.
- **Bodyless & empty-JSON `POST` compatibility:** `POST /api/organizer/events/:id/cancel` takes no request fields; its encapsulated Fastify scope accepts both bodyless `POST` requests (used by `api.ts`'s `json("POST")` and plain `curl -X POST`) and empty/object `application/json` payloads (`""` or `"{}"`), while still mapping malformed non-empty JSON (`"{bad"`) to `422 invalid_request` after authentication.
- **Inline DOM confirmation instead of `window.confirm`:** Two-step inline buttons (`"Cancelar evento"` revealing `"Confirmar cancelamento"` and `"Voltar"`) satisfy the confirmation UX without native browser modal dialogs that stall headless automation.
- **Quality gate configuration:** Per user confirmation during spec clarification, `contract.md` declares `./scripts/gates.sh` as the single automated gate command while `scripts/e2e/steps/50-cancellation.sh` extends the reserved `50-` E2E regression sequence.

---

## 2. Architecture Impact

### Affected Components
- `apps/api/src/domain/tickets/cancel-event.ts` — transactional event cancellation and batch ticket transition inside the `ADR-001` write boundary.
- `apps/api/src/domain/tickets/payment-poller.ts` — deterministic `ticket_id ASC` update ordering over claimed `payment_jobs` batch.
- `apps/api/src/routes/organizer-event-cancel.ts` — autoloaded `POST /api/organizer/events/:id/cancel` handler under `registerOrganizerScope` + `findOwnedEventOr404`.
- `apps/web/src/api.ts` — `CancelledOrganizerEvent` type and `cancelEvent(id)` client function.
- `apps/web/src/pages/EventManagePage.tsx` — inline confirmation controls for `published` events and immediate transition to locked `Cancelado` state.
- `scripts/e2e/steps/50-cancellation.sh` — default-mode E2E verification (`0001` + `0003` tickets, `≤ 10 s` transition, `> 45 s` late-gateway immutability).

```mermaid
flowchart TD
  Organizer["Organizer Browser / CLI"] -->|"POST /api/organizer/events/:id/cancel"| CancelRoute["routes/organizer-event-cancel.ts"]
  ManagePage["pages/EventManagePage.tsx"] -->|"cancelEvent(id)"| ApiClient["web/src/api.ts"]
  ApiClient -->|"POST (cookie)"| CancelRoute

  CancelRoute -->|"1. onRequest auth (401/403)"| SessionAuth["plugins/session-auth.ts (registerOrganizerScope)"]
  CancelRoute -->|"2. ownership check (404)"| Guard["domain/events/owned-event.ts (findOwnedEventOr404)"]
  CancelRoute -->|"3. cancelEvent(pool, input)"| CancelDomain["domain/tickets/cancel-event.ts"]

  CancelDomain -->|"1. SELECT ... FOR UPDATE"| Events[("events")]
  CancelDomain -->|"2. ORDER BY id ASC FOR UPDATE + CASE status UPDATE"| Tickets[("tickets")]

  Poller["domain/tickets/payment-poller.ts"] -->|"1. FOR UPDATE SKIP LOCKED"| PaymentJobs[("payment_jobs")]
  Poller -->|"2. ticket_id ASC: WHERE status = 'pending'"| Tickets
  Poller -->|"3. unconditional done_at = now()"| PaymentJobs
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Cancellation atomicity & `≤ 10 s` refund/cancel SLA (`ADR-001`, `ADR-002`, `R11`) | Execute `UPDATE events SET status = 'cancelled', cancelled_at = now()` and batch `UPDATE tickets SET status = CASE ...` synchronously inside one short `READ COMMITTED` transaction holding `FOR UPDATE` on `events` (using only transaction `client`) | Enqueue background refund jobs in `payment_jobs` or a separate `refund_jobs` table | Completes all ticket status transitions in milliseconds (well within `≤ 10 s`) with zero extra tables or background queues, serializing cleanly against `reserveSeat` and `updateCapacity` |
| Deadlock-free interaction between `cancelEvent` and `payment-poller` (`ADR-001`, `ADR-002`) | Never touch `payment_jobs` in `cancelEvent` (preserving table order `events → payment_jobs → tickets`), lock event tickets in `ORDER BY id ASC FOR UPDATE` via CTE in `cancelEvent`, and sort claimed `jobsRes.rows` by `ticket_id ASC` in `processDuePaymentJobs` | Delete/cancel pending `payment_jobs` during `cancelEvent`, or update `tickets` in arbitrary index/job order | Leaves due `payment_jobs` to be closed harmlessly at `run_at` (`WHERE status = 'pending'` affects `0` rows + unconditional `done_at = now()`), guaranteeing mathematically zero table-level or row-level `40P01` deadlocks |
| Route isolation for parallel Wave 4 (`ADR-003`) | Place `POST /api/organizer/events/:id/cancel` in its own autoloaded file `apps/api/src/routes/organizer-event-cancel.ts` and import `cancelEvent` directly from `../domain/tickets/cancel-event.js` | Edit `apps/api/src/routes/organizer-events.ts` and re-export from `apps/api/src/domain/tickets/index.ts` | Keeps `F05`'s backend additions self-contained in new files, eliminating cross-branch code conflicts in Wave 4 and keeping `organizer-events.ts` concise |
| Post-cancellation `availableSeats` reporting (`R05`) | Compute `availableSeats: computeAvailableSeats(res.event, 0)` (`0`) and include `availableSeats: 0`, `refundedTickets`, and `cancelledTickets` alongside `toEventJson(res.event)` in the `200` response of `POST /api/organizer/events/:id/cancel` | Mutate `toEventJson` globally for all organizer endpoints | Exposes `availableSeats = 0` directly on the cancel HTTP response (`AC-F05-2`) while keeping `GET/POST/PATCH/publish` exact-key assertions in `organizer-events.test.ts` untouched |
| Organizer UI confirmation pattern (`R04`, `R11`) | Inline React state toggle on `EventManagePage.tsx` (`"Cancelar evento"` → `"Confirmar cancelamento"` + `"Voltar"`) shown only when `event.status === "published"` | Browser-native `window.confirm()` dialog | Prevents accidental single-click irreversible cancellation while remaining 100% deterministic in real browsers and headless UI evaluators |

---

## 4. Component Overview

### Database (`apps/api/migrations/`)

| Migration File | Tables Affected | Operation | Notes |
|---|---|---|---|
| *(none — zero migrations in Wave 4)* | `events`, `tickets`, `payment_jobs` | Reuses existing schema from `002_events.sql` and `003_tickets_and_payment_jobs.sql` | `events.status` (`'cancelled'`), `events.cancelled_at`, `tickets.status` (`'cancelled'`, `'refunded'`), `idx_tickets_event_status`, and `idx_payment_jobs_due` already exist |

### Backend (`apps/api/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/src/domain/tickets/cancel-event.ts` | New | Transactional event cancellation (`ADR-001`, `ADR-002`, `R11`, `R13`) | Acquire `SELECT * FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE` using transaction `client`; reject missing/foreign (`not_found`), `draft` (`event_not_published`), or `cancelled` (`event_already_cancelled`); set `events.status = 'cancelled'` and `cancelled_at = now()`; lock & batch-update `tickets` in `id ASC` order (`confirmed → refunded`, `pending → cancelled`, preserving `declined`) without touching `payment_jobs` |
| `apps/api/src/domain/tickets/payment-poller.ts` | Modified | Deterministic intra-table ticket lock order (`ADR-002`) | Sort claimed `jobsRes.rows` by `ticket_id ASC` before running `UPDATE tickets ... WHERE id = $1 AND status = 'pending'` so multi-ticket batches never invert row lock order against `cancelEvent` |
| `apps/api/src/routes/organizer-event-cancel.ts` | New | Organizer cancellation endpoint (`R04`, `R11`, `R13`) | Autoloaded Fastify plugin inside `registerOrganizerScope`; tolerate empty body even with `Content-Type: application/json` while mapping malformed JSON to `422 invalid_request`; enforce `findOwnedEventOr404` (`404 event_not_found`); delegate to `cancelEvent` mapping `draft`/`cancelled` to `409` and success to `200` |

### Frontend (`apps/web/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/web/src/api.ts` | Modified | Typed HTTP client helper | Add `CancelledOrganizerEvent` (`OrganizerEvent & { availableSeats: 0; refundedTickets: number; cancelledTickets: number }`) and `cancelEvent(id)` calling `POST /api/organizer/events/:id/cancel` |
| `apps/web/src/pages/EventManagePage.tsx` | Modified | Organizer management page (`/organizador/eventos/:id`, `R04`, `R11`) | Render `"Cancelar evento"` button when `event.status === "published"`; expand inline confirmation (`"Confirmar cancelamento"` / `"Voltar"`); invoke `cancelEvent(id)` via `run(...)` so status switches to `Cancelado`, inputs and `"Salvar"` lock (`disabled`), and cancel/publish buttons disappear |

### Harness (`scripts/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `scripts/e2e/steps/50-cancellation.sh` | New | Default-mode E2E regression (`50-` prefix) | Create & publish event as `Organizador A`; buy `0001` (wait `≤ 5 s` for `confirmed`) and `0003` (`pending`); verify `404` for `Organizador B` and `409` on draft; cancel event before `30 s`; assert `refunded` + `cancelled` in `≤ 10 s`, storefront removal, `404` on new purchase, `409` on edit/republish/re-cancel, and `cancelled` preserved at `> 45 s` after `0003` purchase |

---

## 5. API Contracts

### Endpoint 1: Cancel Owned Published Event
- **Method:** `POST`
- **Path:** `/api/organizer/events/:id/cancel`
- **Authentication:** Cookie `catraca_session` via `registerOrganizerScope` (`organizer` role only) + `findOwnedEventOr404` (`R13`)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `:id` (param) | `string` | Yes | Owned `events.id` (`WHERE id = $1 AND organizer_id = $2`) | Target event ID to cancel irreversibly |
| *(body)* | `empty \| object` | No | Optional empty body or JSON object `{}`; malformed non-empty JSON returns `422` | Action endpoint requires no body fields |

**Request Example:**
```json
{}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `id` | `string` | Event ID (`evt_<16hex>`) |
| `name` | `string` | Event name |
| `startsAt` | `string` | ISO-8601 UTC start timestamp |
| `location` | `string` | Event location |
| `capacity` | `integer` | Configured event capacity |
| `priceCents` | `integer` | Event price in BRL cents |
| `status` | `string` | Always `"cancelled"` |
| `cancelledAt` | `string` | Non-null ISO-8601 UTC cancellation timestamp |
| `availableSeats` | `integer` | Always `0` for cancelled events (`R05`) |
| `refundedTickets` | `integer` | Count of `confirmed` tickets transitioned to `refunded` |
| `cancelledTickets` | `integer` | Count of `pending` tickets transitioned to `cancelled` |
| `createdAt` | `string` | ISO-8601 UTC creation timestamp |
| `updatedAt` | `string` | ISO-8601 UTC update timestamp |

**Response Example:**
```json
{
  "id": "evt_9f3a1c0b7d2e4a55",
  "name": "Show E3 Cancelamento",
  "startsAt": "2027-03-10T22:00:00.000Z",
  "location": "Bar do Zé, Rua A, 100",
  "capacity": 5,
  "priceCents": 5000,
  "status": "cancelled",
  "cancelledAt": "2026-12-02T22:55:00.000Z",
  "availableSeats": 0,
  "refundedTickets": 1,
  "cancelledTickets": 1,
  "createdAt": "2026-12-02T22:50:00.000Z",
  "updatedAt": "2026-12-02T22:55:00.000Z"
}
```

**Error Codes (evaluated in strict order `401/403 → 422 (malformed JSON) → 404 → 409`):**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing, expired, or invalid `catraca_session` cookie (including requests supplying only `X-Api-Key`) |
| `forbidden` | `403` | Authenticated user has role `participant` instead of `organizer` |
| `invalid_request` | `422` | Malformed non-empty JSON body (e.g., `"{bad"`) |
| `event_not_found` | `404` | Event does not exist or belongs to another organizer (`{ "error": "event_not_found", "message": "Evento não encontrado." }`, `R13`) |
| `event_not_published` | `409` | Event is still in `draft` status (`{ "error": "event_not_published", "message": "Apenas eventos publicados podem ser cancelados." }`) |
| `event_cancelled` | `409` | Event is already `cancelled` (`{ "error": "event_cancelled", "message": "Evento já está cancelado." }`) |

---

### Post-Cancellation Behavior on Existing Endpoints (`R02`, `R05`, `R09`, `R11`)

| Existing Endpoint | Post-Cancellation Behavior |
|---|---|
| `GET /api/events` | Excludes the cancelled event immediately (`WHERE e.status = 'published'`) |
| `POST /api/events/:id/purchases` | Rejects new purchases under `FOR UPDATE` with `404 { "error": "event_not_available", "message": "Evento indisponível para compra." }` |
| `PATCH /api/organizer/events/:id` | Rejects any field or capacity edit with `409 { "error": "event_cancelled", "message": "Evento cancelado não pode ser alterado." }` |
| `POST /api/organizer/events/:id/publish` | Rejects republication with `409 { "error": "event_cancelled", "message": "Evento cancelado não pode ser alterado." }` |
| `GET /api/me/tickets` | Returns `status: "refunded"` (rendered as `estornado`) for previously `confirmed` tickets and `status: "cancelled"` (rendered as `cancelado`) for previously `pending` tickets |

---

## 6. Data Model

`F05` introduces **zero schema migrations**, operating exclusively on the final tables delivered in `002_events.sql` and `003_tickets_and_payment_jobs.sql`.

### Table: `events` (existing — `002_events.sql`)

| Column | Type | Nullable | Default | Role in `F05` |
|---|---|---|---|---|
| `id` | `text` | No | - | Target row locked via `FOR UPDATE` (`step 1` of lock order) |
| `organizer_id` | `text` | No | - | Ownership filter `WHERE id = $1 AND organizer_id = $2` (`R13`) |
| `status` | `text` | No | `'draft'` | Checked `= 'published'`; updated to `'cancelled'` |
| `cancelled_at` | `timestamptz` | Yes | - | Populated with `now()` on cancellation |
| `updated_at` | `timestamptz` | No | `now()` | Updated to `now()` on cancellation |

### Table: `tickets` (existing — `003_tickets_and_payment_jobs.sql`)

| Column | Type | Nullable | Default | Role in `F05` |
|---|---|---|---|---|
| `id` | `text` | No | - | Locked in deterministic `ORDER BY id ASC FOR UPDATE` order |
| `event_id` | `text` | No | - | Filtered via `idx_tickets_event_status` on `(event_id, status)` |
| `user_id` | `text` | Yes | - | Both participant (`NOT NULL`) and Partner API (`NULL`) rows transition identically |
| `status` | `text` | No | `'pending'` | `'confirmed' → 'refunded'`, `'pending' → 'cancelled'`, `'declined'` unchanged; poller `WHERE status = 'pending'` never overwrites `'cancelled'` or `'refunded'` |
| `updated_at` | `timestamptz` | No | `now()` | Updated to `now()` for transitioned rows |

### Table: `payment_jobs` (existing — `003_tickets_and_payment_jobs.sql`)

| Column | Type | Nullable | Default | Role in `F05` |
|---|---|---|---|---|
| `id` | `text` | No | - | Claimed exclusively by `payment-poller.ts` (`FOR UPDATE SKIP LOCKED`), **never** touched by `cancelEvent` |
| `ticket_id` | `text` | No | - | Sorted ascending in memory by poller before locking `tickets` |
| `run_at` | `timestamptz` | No | - | Indexed via `idx_payment_jobs_due` (`WHERE done_at IS NULL`) |
| `done_at` | `timestamptz` | Yes | - | Set unconditionally to `now()` when due, even when `UPDATE tickets ... WHERE status = 'pending'` updates `0` rows (`ADR-002`) |

**Transactional SQL Executed by `cancelEvent` (`apps/api/src/domain/tickets/cancel-event.ts`):**
```sql
-- 1. Lock owned event row first (ADR-001: events -> payment_jobs -> tickets; R13 ownership)
SELECT * FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE;

-- 2. Mark event cancelled
UPDATE events
SET status = 'cancelled', cancelled_at = now(), updated_at = now()
WHERE id = $1
RETURNING *;

-- 3. Deterministically lock & batch-transition affected tickets (never touching payment_jobs)
WITH locked_tickets AS (
  SELECT id
  FROM tickets
  WHERE event_id = $1
    AND status IN ('confirmed', 'pending')
  ORDER BY id ASC
  FOR UPDATE
)
UPDATE tickets AS t
SET status = CASE t.status
      WHEN 'confirmed' THEN 'refunded'
      WHEN 'pending' THEN 'cancelled'
    END,
    updated_at = now()
FROM locked_tickets AS lt
WHERE t.id = lt.id
RETURNING t.status;
```

---

## 7. Testing Strategy

Automated suites execute via `./scripts/gates.sh` against isolated PostgreSQL database `catraca_test` (`GATEWAY_FAST_MS=50` by default, with explicit low `GATEWAY_FAST_MS` / `pollMs` in deadlock-stress tests). Live default-mode timing (`≤ 10 s` transition and `> 45 s` slow-card immutability) is exercised by `scripts/e2e/steps/50-cancellation.sh`.

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/domain/tickets/cancel-event.test.ts` | Integration, Race & Deadlock Stress | `cancelEvent`, `processDuePaymentJobs`, `startPaymentPoller`, `reserveSeat`, `updateCapacity` | 100% of `ADR-001` & `ADR-002` invariants, channel neutrality, race serialization, and zero `40P01` deadlocks |
| `apps/api/src/routes/organizer-event-cancel.test.ts` | Integration (`app.inject`) | `POST /api/organizer/events/:id/cancel` + cross-endpoint invariants (`GET /api/events`, `POST /api/events/:id/purchases`, `PATCH`, `publish`, `GET /api/me/tickets`) | 100% of status/error precedence (`401/403 → 422 → 404 → 409 → 200`), `R02`, `R05`, `R11`, `R13` |
| `scripts/e2e/steps/50-cancellation.sh` | Live E2E (`curl`) | Full single-port stack in default gateway mode | Real `0001` (`confirmed`) + `0003` (`pending` `30–40 s`) cancellation, `≤ 10 s` check, and `> 45 s` immutability |

### `cancel-event.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `cancels published event and batch-transitions storefront and partner tickets while preserving declined` | Creates published event with storefront (`user_id` set) and partner (`user_id = null`) tickets in `confirmed`, `pending`, and `declined` states; calls `cancelEvent` | Returns `ok: true`, `event.status === 'cancelled'`, `cancelled_at !== null`, `computeAvailableSeats(event, occupied) === 0`; `confirmed → refunded`, `pending → cancelled`, `declined` unchanged; `payment_jobs.done_at` still `NULL` prior to poller run |
| `rejects missing, foreign, draft, and already cancelled events without side effects` | Calls `cancelEvent` with unknown ID, `Organizador B` ID, `draft` event, and already `cancelled` event | Returns `not_found`, `not_found`, `event_not_published`, and `event_already_cancelled`; DB rows unchanged |
| `preserves cancelled and refunded tickets when late 0003/0004 payment_jobs fire` | Reserves `0001` (processed to `confirmed`) and `0003` (`pending`), cancels event, advances `0003` `payment_jobs.run_at <= now()`, runs `processDuePaymentJobs` | `0001` stays `refunded`, `0003` stays `cancelled`, and `0003`'s `payment_jobs.done_at` becomes non-null |
| `serializes concurrent reserveSeat and updateCapacity calls against cancelEvent` | Runs 20 iterations firing concurrent `reserveSeat`, `updateCapacity`, and `cancelEvent` against a published event | Zero unhandled errors; event ends `cancelled`; every accepted reservation created before `cancelEvent` ends `cancelled`, and every reservation after `cancelEvent` returns `event_not_available`; zero `pending` or `confirmed` tickets survive |
| `completes 30 concurrent multi-ticket cancellation bursts against an active fast poller with zero 40P01 deadlocks` | Starts `startPaymentPoller({ pollMs: 5 })`; across 30 events (each with 6 `0001`/`0002` tickets using `GATEWAY_FAST_MS: "10"`), triggers `cancelEvent` right as jobs mature, then drains remaining due jobs | Zero `40P01` deadlock errors in poller or `cancelEvent`; zero `pending` or `confirmed` tickets on any cancelled event; all 180 `payment_jobs` rows reach `done_at IS NOT NULL` |

### `organizer-event-cancel.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `cancels owned published event with bodyless POST and JSON {} and transitions participant tickets` | `Organizador A` publishes `E1`, `Participante Demo` buys `0001` (`confirmed`) and `0003` (`pending`), `Organizador A` calls `POST /api/organizer/events/:id/cancel` | `200` with `status: "cancelled"`, non-null `cancelledAt`, `availableSeats: 0`, `refundedTickets: 1`, `cancelledTickets: 1`; `GET /api/me/tickets` immediately shows `refunded` and `cancelled` |
| `enforces post-cancellation invariants across storefront, purchase, edit, and publish routes` | After cancelling `E1`, calls `GET /api/events`, `POST /api/events/:id/purchases`, `PATCH /api/organizer/events/:id` (price and capacity), `POST /api/organizer/events/:id/publish`, and a second `cancel` | `GET /api/events` excludes `E1`; purchase returns `404 event_not_available`; `PATCH`, `publish`, and second `cancel` all return `409 event_cancelled` |
| `rejects draft event with 409 event_not_published` | `Organizador A` creates draft `E_draft` and calls `POST /api/organizer/events/:id/cancel` | `409` with `error: "event_not_published"`; event remains `draft` |
| `returns byte-identical 404 for foreign organizer and nonexistent event ID` | `Organizador B` calls `POST /api/organizer/events/<E1.id>/cancel` and `POST /api/organizer/events/evt_missing/cancel` | Both return `404` with exact `{ "error": "event_not_found", "message": "Evento não encontrado." }` matching `GET /api/organizer/events/:id`; `E1` remains `published` |
| `enforces RBAC and malformed JSON handling` | Tests unauthenticated visitor (`401`), `X-Api-Key` (`401`), `Participante Demo` (`403`), malformed JSON `"{bad"` without auth (`401`) and with `Organizador A` auth (`422`), and empty body with `Content-Type: application/json` (`200`) | Exact HTTP status codes and error codes |
