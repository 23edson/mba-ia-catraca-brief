# Technical Specification: F04 — API de Parceiros (Contrato Fixo)

**Feature ID:** `F04` · **Wave:** `4` (parallel with `F05`) · **Complexity:** `medium`  
**Binding ADRs:** [ADR-001](../decisions/ADR-001-concorrencia-reserva-vagas-r07.md), [ADR-002](../decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md), [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Implements the fixed-contract Partner REST API in an isolated, autoloaded Fastify route module (`apps/api/src/routes/partner.ts`) exposing `GET /api/partner/events`, `POST /api/partner/events/:eventId/purchases`, and `GET /api/partner/tickets/:ticketId`, together with automated integration/concurrency tests (`apps/api/src/routes/partner.test.ts`) and continuous default-mode E2E regression step `scripts/e2e/steps/40-partner-api.sh`.

### Why
External partner systems integrate against a strict wire contract verified directly from the command line (`curl` and `xargs -P 30`). `F04` connects that wire contract to the existing authentication boundary from `F01` (`registerPartnerAuth` in `onRequest`), event catalog from `F02`, and pessimistic reservation + `payment_jobs` engine from `F03` (`reserveSeat`, `computeAvailableSeats`, and the `SKIP LOCKED` poller) without duplicating business logic or touching shared files modified in parallel by `F05`.

### Scope

**Included:**
- Autoloaded Fastify plugin `apps/api/src/routes/partner.ts` encapsulating `/api/partner/*` with `registerPartnerAuth` (`X-Api-Key` validation in `onRequest` and parser-error conversion to `422 {"error":"invalid_request"}`).
- `GET /api/partner/events` returning a top-level JSON array of `published` events with exact keys `id`, `name`, `startsAt`, `priceCents`, `availableSeats` (`R02`, `R05`).
- `POST /api/partner/events/:eventId/purchases` enforcing strict error precedence `401 unauthorized → 422 invalid_request → 404 event_not_available → 409 sold_out → 202 pending` (`{ ticketId, code, status: "pending" }`) via manual Zod validation in `preHandler` and direct delegation to `reserveSeat` with `userId = null` (`R05`, `R06`, `R07`, `R08`, `ADR-001`, `ADR-002`, `ADR-003`).
- `GET /api/partner/tickets/:ticketId` returning exact keys `ticketId`, `code`, `eventId`, `status`, `checkedIn` (`used_at !== null`) for tickets created through either the Partner API or the web storefront, or `404 {"error":"ticket_not_found"}`.
- Integration and concurrency suite `apps/api/src/routes/partner.test.ts` and default-mode E2E step `scripts/e2e/steps/40-partner-api.sh` (including two rounds of `seq 30 | xargs -P 30` against fresh 5-seat events).

**Excluded (owned by other features):**
- New database tables, columns, or SQL migrations (all final schema migrations landed in `F01`–`F03`).
- Event cancellation endpoint/UI and `cancel-event.ts` (`F05`, delivered in parallel in Wave 4; `F04` already respects `events.status = 'cancelled'` and ticket statuses `'cancelled' | 'refunded'` via the existing schema).
- Organizer check-in (`check-in.ts`) and organizer event dashboard (`F06`, Wave 5; `F04` already derives `checkedIn` from `tickets.used_at IS NOT NULL`).
- Edits to shared files (`AGENTS.md`, `app.ts`, `domain/tickets/*`, existing route/test files) so Wave 4 parallel merge with `F05` stays conflict-free outside `docs/prd_progress.json`.

### Assumptions & Project Conventions
- **Zero new npm dependencies (Ponytail):** Uses existing `fastify` (`^5.2.1`), `zod` (`^3.24.2`), `pg` (`^8.13.3`), and Vitest (`Context7`-verified lifecycle and `safeParse` semantics).
- **ADR-001 mechanical guard compliance:** `apps/api/src/routes/partner.ts` performs read-only `SELECT` queries for event listing and ticket lookup, and delegates all `tickets`/`payment_jobs` writes exclusively to `reserveSeat` from `apps/api/src/domain/tickets/index.js`.
- **Wave 4 zero-conflict boundary:** `buildApp` autoloads `apps/api/src/routes/partner.ts` and `scripts/e2e-evaluator-flow.sh` autoloads `scripts/e2e/steps/40-partner-api.sh`, requiring zero edits to shared registries.
- **Exact fixed-contract payloads:** Unlike participant/organizer web routes that include human-facing `message` strings, `/api/partner/*` error responses emit the exact single-key JSON bodies required by the brief (`{"error":"unauthorized"}`, `{"error":"invalid_request"}`, `{"error":"event_not_available"}`, `{"error":"sold_out"}`, `{"error":"ticket_not_found"}`), and `GET /api/partner/events` returns a bare JSON array `[...]` (not `{ events: [...] }`).
- **Card privacy & email normalization:** `buyerEmail` is trimmed, validated with Zod `.email()`, and lowercased before passing to `reserveSeat`; `cardNumber` is validated unmodified against `CARD_NUMBER_RE` (`/^\d{16}$/`) so whitespace/non-digit characters fail with `422 invalid_request`, and the full 16-digit PAN is never logged or persisted (`ADR-002`).

---

## 2. Architecture Impact

### Affected Components
- `apps/api/src/routes/partner.ts` — new encapsulated Partner API route plugin autoloaded by `buildApp`.
- `apps/api/src/routes/partner.test.ts` — new integration, precedence, cross-channel, and 30x concurrency test suite.
- `scripts/e2e/steps/40-partner-api.sh` — new default-mode E2E regression script (`40-` prefix reserved for `F04`).

```mermaid
flowchart TD
  PartnerClient["External Partner CLI / System"] -->|"X-Api-Key + HTTP"| PartnerScope["routes/partner.ts (encapsulated Fastify plugin)"]
  PartnerScope -->|"1. onRequest hook + setErrorHandler"| PartnerAuth["plugins/partner-auth.ts"]
  PartnerAuth -->|"SHA-256 key lookup"| ApiKeys[("partner_api_keys")]

  PartnerScope -->|"GET /api/partner/events"| EventsQuery["Published Events + Occupied Count"]
  EventsQuery -->|"computeAvailableSeats()"| TicketDomain["domain/tickets/index.ts"]
  EventsQuery --> EventsTable[("events")]
  EventsQuery --> TicketsTable[("tickets")]

  PartnerScope -->|"2. preHandler Zod safeParse"| PurchaseValidation["buyerEmail + 16-digit cardNumber"]
  PurchaseValidation -->|"3. reserveSeat(pool, userId: null)"| ReserveSeat["domain/tickets/reserve-seat.ts"]
  ReserveSeat -->|"FOR UPDATE"| EventsTable
  ReserveSeat -->|"INSERT pending"| TicketsTable
  ReserveSeat -->|"INSERT run_at in SQL"| PaymentJobs[("payment_jobs")]

  Poller["domain/tickets/payment-poller.ts"] -->|"FOR UPDATE SKIP LOCKED"| PaymentJobs
  Poller -->|"WHERE status = 'pending'"| TicketsTable

  PartnerScope -->|"GET /api/partner/tickets/:ticketId"| TicketLookup["Channel-neutral SELECT by id"]
  TicketLookup --> TicketsTable
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Auth & error-precedence pipeline (`ADR-003`) | Register `registerPartnerAuth(scope)` on an encapsulated Fastify child scope (`onRequest` `X-Api-Key` check + `removeContentTypeParser("text/plain")` + `setErrorHandler` mapping `SyntaxError`/`FST_ERR_CTP_*` to `422`) and run manual Zod `.safeParse(request.body)` in `preHandler` on `POST /api/partner/events/:eventId/purchases` before calling `reserveSeat` | Fastify built-in JSON Schema `schema.body` validation or validating inside `reserveSeat` after querying `events` | Requires ~15 lines of explicit `preHandler` Zod wiring, guaranteeing exact `401 → 422 → 404 → 409 → 202` precedence even on malformed JSON, empty bodies, unsupported `Content-Type`, or nonexistent `eventId` |
| Reservation & seat math reuse (`ADR-001`, `ADR-002`, `R05`–`R08`) | Delegate purchases directly to `reserveSeat(scope.db, { eventId, userId: null, buyerEmail, cardNumber })` and compute `availableSeats` with `computeAvailableSeats` over `LEFT JOIN tickets ON status IN ('pending', 'confirmed')` | Dedicated partner SQL insert or separate partner ticket table | Zero duplicate SQL write paths, mechanical compliance with `checkAdr001WriteBoundary`, and automatic sharing of one seat pool, poller, check-in, cancellation, and dashboard across storefront and Partner API |
| Strict wire-contract serialization | Construct explicit response objects with exact brief keys (`[ { id, name, startsAt, priceCents, availableSeats } ]`, `{ ticketId, code, status }`, `{ ticketId, code, eventId, status, checkedIn }`, and `{"error":"<code>"}`) | Reusing storefront serializer `{ events: [...] }` or attaching extra fields (`location`, `priceCents` on `202`, `message` on errors) | Keeps web and partner DTO mappers separate (~25 lines) so automated CLI evaluators asserting exact keys and shapes never encounter unexpected properties |
| Wave 4 file-touch isolation | Add only `apps/api/src/routes/partner.ts`, `apps/api/src/routes/partner.test.ts`, and `scripts/e2e/steps/40-partner-api.sh` (plus `docs/F04-api-parceiros/*` and `F04`'s block in `docs/prd_progress.json`) | Editing `AGENTS.md`, `app.ts`, or `domain/tickets/index.ts` in `F04` | Avoids every avoidable merge conflict with parallel branch `f05-cancelamento`, leaving `docs/prd_progress.json` as the sole expected Wave 4 merge resolution |

---

## 4. Component Overview

### Database (`apps/api/migrations/`)

*No new migrations in `F04` (Waves 4 and 5 add zero schema migrations; `001_auth_and_partner_keys.sql`, `002_events.sql`, and `003_tickets_and_payment_jobs.sql` already provide the complete schema).*

### Backend (`apps/api/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/src/routes/partner.ts` | New | Fixed-contract Partner API plugin | Register `registerPartnerAuth` inside encapsulated scope; implement `GET /api/partner/events`, `POST /api/partner/events/:eventId/purchases` (manual Zod `preHandler` + `reserveSeat` delegation with `userId: null`), and `GET /api/partner/tickets/:ticketId` (`checkedIn = used_at !== null`) |
| `apps/api/src/routes/partner.test.ts` | New | Partner API integration & concurrency tests | Verify `401` isolation on all 3 routes (including malformed JSON and session cookies), `422 → 404 → 409 → 202` precedence, exact DTO keys, cross-channel seat pool and ticket lookup (`checkedIn`), and 2 rounds of 30x concurrent purchases |

### Frontend (`apps/web/`)

*No frontend files created or modified in `F04` (`StorefrontPage.tsx` from `F03` already consumes `GET /api/events` `availableSeats` and renders `Ingressos esgotados` when Partner API purchases exhaust capacity).*

### Harness & E2E (`scripts/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `scripts/e2e/steps/40-partner-api.sh` | New | Default-mode Partner API E2E step (`40-` prefix) | Exercise `401`/`422`/`404`/`409`/`202`/`200` contracts via `curl`, draft-to-published visibility, cross-channel ticket lookup, `0001` confirmation `<= 5 s`, `0002` seat release, and two `seq 30 \| xargs -P 30` concurrency rounds against fresh 5-seat events |

---

## 5. API Contracts

### Endpoint 1: List Published Events for Sale
- **Method:** `GET`
- **Path:** `/api/partner/events`
- **Authentication:** `X-Api-Key` header validated in `onRequest` against active SHA-256 hash in `partner_api_keys` (demo key: `demo-catraca-partner-key`)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `X-Api-Key` (header) | `string` | Yes | Non-empty active partner key | Partner authentication key |

**Request Example:**
```json
{}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `$` (root) | `array` | Top-level JSON array of `published` events ordered by `starts_at ASC, id ASC` (excludes `draft` and `cancelled`) |
| `[].id` | `string` | Event ID (`evt_<16hex>`) |
| `[].name` | `string` | Event name |
| `[].startsAt` | `string` | ISO-8601 timestamp (`starts_at.toISOString()`) |
| `[].priceCents` | `integer` | Current ticket price in BRL cents |
| `[].availableSeats` | `integer` | Available seats per `R05`: `capacity - COUNT(pending + confirmed)` |

**Response Example:**
```json
[
  {
    "id": "evt_8f2k9a0b3c4d7e8f",
    "name": "Jazz no Porão",
    "startsAt": "2027-03-10T22:00:00.000Z",
    "priceCents": 10000,
    "availableSeats": 2
  }
]
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing, empty, or invalid `X-Api-Key` (or web session cookie without valid `X-Api-Key`), body `{"error":"unauthorized"}` |
| `internal_error` | `500` | Unexpected server/database failure, body `{"error":"internal_error"}` |

---

### Endpoint 2: Purchase Single Ticket via Partner API
- **Method:** `POST`
- **Path:** `/api/partner/events/:eventId/purchases`
- **Authentication:** `X-Api-Key` header validated in `onRequest` before body parsing

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `X-Api-Key` (header) | `string` | Yes | Non-empty active partner key | Checked first in `onRequest` (`401` on failure) |
| `Content-Type` (header) | `string` | Yes | `application/json` | Non-JSON media types or malformed JSON fail with `422 invalid_request` |
| `:eventId` (param) | `string` | Yes | Non-empty path parameter | Target event ID |
| `buyerEmail` | `string` | Yes | `z.string().trim().min(1).max(254).email()` (lowercased after validation) | External buyer email persisted on `tickets.buyer_email` (`user_id = NULL`) |
| `cardNumber` | `string` | Yes | `z.string().regex(/^\d{16}$/)` (exact 16 ASCII digits, untrimmed) | Simulated payment card number; full PAN is never persisted |

**Request Example:**
```json
{
  "buyerEmail": "ana@example.com",
  "cardNumber": "4000000000000001"
}
```

**Response (Success — `202`):**

| Field | Type | Description |
|---|---|---|
| `ticketId` | `string` | Created ticket ID (`tkt_<16hex>`) |
| `code` | `string` | Unique 8-character uppercase alphanumeric check-in code |
| `status` | `string` | Always `"pending"` upon creation (`R06`) |

**Response Example:**
```json
{
  "ticketId": "tkt_51xq9a0b3c4d7e8f",
  "code": "K7Q2M9XA",
  "status": "pending"
}
```

**Error Codes (evaluated in strict order `401 → 422 → 404 → 409`):**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing or invalid `X-Api-Key`, even if body is malformed JSON or invalid (`{"error":"unauthorized"}`) |
| `invalid_request` | `422` | Malformed/empty JSON, unsupported `Content-Type`, non-object JSON, missing `buyerEmail`/`cardNumber`, invalid email format, or `cardNumber` not matching `/^\d{16}$/`, evaluated before event lookup (`{"error":"invalid_request"}`) |
| `event_not_available` | `404` | Event does not exist or has status `draft` or `cancelled` (`{"error":"event_not_available"}`) |
| `sold_out` | `409` | Event has zero available seats (`occupied >= capacity` under `FOR UPDATE`), body `{"error":"sold_out"}` |
| `internal_error` | `500` | Unexpected database error (`{"error":"internal_error"}`) |

---

### Endpoint 3: Query Ticket Status Across Any Sales Channel
- **Method:** `GET`
- **Path:** `/api/partner/tickets/:ticketId`
- **Authentication:** `X-Api-Key` header validated in `onRequest`

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `X-Api-Key` (header) | `string` | Yes | Non-empty active partner key | Partner authentication key |
| `:ticketId` (param) | `string` | Yes | Non-empty path parameter | Ticket ID from Partner API or web storefront |

**Request Example:**
```json
{}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `ticketId` | `string` | Ticket ID (`tickets.id`) |
| `code` | `string` | Unique 8-character check-in code (`tickets.code`) |
| `eventId` | `string` | Associated event ID (`tickets.event_id`) |
| `status` | `string` | `"pending" \| "confirmed" \| "declined" \| "cancelled" \| "refunded"` |
| `checkedIn` | `boolean` | `true` when `tickets.used_at IS NOT NULL`, otherwise `false` |

**Response Example:**
```json
{
  "ticketId": "tkt_51xq9a0b3c4d7e8f",
  "code": "K7Q2M9XA",
  "eventId": "evt_8f2k9a0b3c4d7e8f",
  "status": "confirmed",
  "checkedIn": false
}
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing or invalid `X-Api-Key` (`{"error":"unauthorized"}`) |
| `ticket_not_found` | `404` | No row in `tickets` matches `:ticketId` (`{"error":"ticket_not_found"}`) |
| `internal_error` | `500` | Unexpected database error (`{"error":"internal_error"}`) |

---

## 6. Data Model

`F04` introduces **zero schema changes** and consumes the existing tables created in `001_auth_and_partner_keys.sql`, `002_events.sql`, and `003_tickets_and_payment_jobs.sql`:

### Consumed Table: `partner_api_keys` (`001_auth_and_partner_keys.sql`)

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`key_demo_partner` in seed) |
| `key_hash` | `text` | No | - | Unique SHA-256 hex digest of raw `X-Api-Key` |
| `label` | `text` | No | - | Human-readable partner label |
| `active` | `boolean` | No | `true` | Only `active = true` keys authenticate |
| `created_at` | `timestamptz` | No | `now()` | Creation timestamp |

### Consumed Table: `events` (`002_events.sql`)

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`evt_<16hex>`), locked `FOR UPDATE` by `reserveSeat` |
| `name` | `text` | No | - | Returned as `name` in `GET /api/partner/events` |
| `starts_at` | `timestamptz` | No | - | Returned as ISO-8601 `startsAt` |
| `capacity` | `integer` | No | - | Total seat capacity (`>= 1`) |
| `price_cents` | `integer` | No | - | Current price in cents (`> 0`), snapshotted onto `tickets.price_cents` |
| `status` | `text` | No | `'draft'` | `'draft' \| 'published' \| 'cancelled'` (only `'published'` listed or purchaseable) |

### Consumed Tables: `tickets` & `payment_jobs` (`003_tickets_and_payment_jobs.sql`)

| Table.Column | Type | Nullable | Partner API Usage |
|---|---|---|---|
| `tickets.id` | `text` | No | Primary key (`tkt_<16hex>`), exposed as `ticketId` |
| `tickets.event_id` | `text` | No | FK to `events(id)`, exposed as `eventId`, indexed by `idx_tickets_event_status (event_id, status)` |
| `tickets.user_id` | `text` | Yes | Always `NULL` for Partner API purchases; non-null for storefront purchases |
| `tickets.buyer_email` | `text` | No | Normalized `buyerEmail` from Partner API request |
| `tickets.code` | `text` | No | Unique 8-char check-in code (`tickets_code_key`) |
| `tickets.price_cents` | `integer` | No | Historical snapshot of `events.price_cents` at purchase time |
| `tickets.status` | `text` | No | `'pending' \| 'confirmed' \| 'declined' \| 'cancelled' \| 'refunded'` |
| `tickets.used_at` | `timestamptz` | Yes | Mapped to `checkedIn: row.used_at !== null` on `GET /api/partner/tickets/:ticketId` |
| `payment_jobs.ticket_id` | `text` | No | Enqueued atomically by `reserveSeat` with SQL `run_at`, polled via partial index `idx_payment_jobs_due` |
| `payment_jobs.card_last4` | `text` | Yes | Stores only last 4 digits (`^\d{4}$`); full 16-digit PAN is never stored |

---

## 7. Testing Strategy

Automated tests run via `./scripts/gates.sh` against isolated `catraca_test` (with `GATEWAY_FAST_MS=50` for fast poller transitions, plus explicit default-mode checks where needed). Live end-to-end verification runs via `./scripts/e2e-evaluator-flow.sh` against `./scripts/up.sh` with zero gateway delay overrides.

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/routes/partner.test.ts` | Integration & Concurrency (`app.inject` + `startPoller`) | `GET /api/partner/events`, `POST /api/partner/events/:eventId/purchases`, `GET /api/partner/tickets/:ticketId` | 100% of auth, error precedence, DTO shapes, cross-channel pool/lookup, and 30x burst invariants |
| `scripts/e2e/steps/40-partner-api.sh` | Live E2E (`curl` + `xargs -P 30`) | Full stack in default gateway mode | End-to-end fixed contract, gateway timing, and two 30-way concurrent HTTP bursts |

### `apps/api/src/routes/partner.test.ts`

| Test Function | Description | Assertions |
|---|---|---|
| `enforces 401 unauthorized on all 3 partner routes for missing key, wrong key, session cookies, and malformed JSON` | Injects `GET /api/partner/events`, `POST /api/partner/events/:eventId/purchases`, and `GET /api/partner/tickets/:ticketId` with no key, wrong key, active `Organizador A` and `Participante Demo` cookies, and invalid/missing key + `"{bad"` / `text/plain` / invalid fields | Every response is `401` with exact JSON `{ error: "unauthorized" }` |
| `lists only published non-cancelled events with exact five keys and accurate cross-channel availableSeats` | Creates `draft`, `published` (`capacity: 4`), and `cancelled` events; adds `pending` (storefront), `confirmed` (partner), `declined`, `cancelled`, and `refunded` tickets; publishes draft event | `200` top-level array; excludes `draft` and `cancelled`; exact keys `["availableSeats", "id", "name", "priceCents", "startsAt"]`; `availableSeats === 2`; newly published event appears immediately |
| `enforces 422 invalid_request before 404 event_not_available on malformed JSON and invalid fields` | Sends valid `X-Api-Key` to nonexistent `/api/partner/events/evt_missing/purchases` with `"{bad"`, empty body, `text/plain`, `null`, `{}`, missing `buyerEmail`, bad `buyerEmail`, `"123"`, `"4000 0000 0000 0001"`, and numeric `cardNumber` | Every response is `422` with exact JSON `{ error: "invalid_request" }`; zero rows in `tickets` or `payment_jobs` |
| `returns 404 event_not_available for nonexistent, draft, and cancelled events` | Sends valid `X-Api-Key` and valid `{ buyerEmail, cardNumber }` for `evt_missing`, `E_draft`, and `E_cancelled` | Every response is `404` with exact JSON `{ error: "event_not_available" }`; zero rows created |
| `creates channel-neutral pending ticket, shares storefront seat pool, resolves via poller, and never stores full PAN` | Buys 1-seat event via Partner API (`user_id = null`), checks `GET /api/events` (`availableSeats: 0`) and `GET /api/me/tickets` (excluded), runs poller on `0002` to `declined` (seat restored) and `0001` to `confirmed` | `202` has exact keys `["code", "status", "ticketId"]`; `user_id IS NULL`; `buyer_email` normalized; full PAN absent from DB; poller updates status and `availableSeats` |
| `enforces exact 5x 202 and 25x 409 sold_out across two rounds of 30 simultaneous purchases on 5-seat events` | Fires 30 concurrent `app.inject` `POST /api/partner/events/:eventId/purchases` requests against fresh 5-seat `E4` and repeats against fresh 5-seat `E5`, followed by 31st request | Both rounds yield `5 × 202` and `25 × 409` (`{ error: "sold_out" }`), zero `500`s, `COUNT(pending + confirmed) = 5` |
| `queries Partner API and storefront tickets with exact five keys and checkedIn flag, and returns 404 ticket_not_found` | Queries `GET /api/partner/tickets/:ticketId` for a partner ticket, a storefront participant ticket (before and after setting `used_at = now()`, and across `cancelled`/`refunded` statuses), and `tkt_unknown` | Existing tickets return `200` with exact keys `["checkedIn", "code", "eventId", "status", "ticketId"]` and accurate `checkedIn` boolean; unknown ID returns `404` `{ error: "ticket_not_found" }` |
