# Technical Specification: F03 — Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos

**Feature ID:** `F03` · **Wave:** `3` · **Complexity:** `complex`  
**Binding ADRs:** [ADR-001](../decisions/ADR-001-concorrencia-reserva-vagas-r07.md), [ADR-002](../decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md), [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Implements the core ticketing engine, final database schema migrations (`003_tickets_and_payment_jobs.sql`), pessimistic concurrency control (`ADR-001`), simulated asynchronous payment gateway and `SKIP LOCKED` poller (`ADR-002`), seat occupancy calculation (`R05`), storefront single-ticket purchase flow (`POST /api/events/:id/purchases` + `/`), participant ticket tracking (`GET /api/me/tickets` + `/meus-ingressos`, `R09`), and organizer capacity editing (`PATCH /api/organizer/events/:id` + `/organizador/eventos/:id`, `R03`). Adds continuous E2E step `scripts/e2e/steps/30-purchases.sh`.

### Why
`F03` is the serialization and schema boundary before parallel Wave 4 (`F04` Partner API ∥ `F05` Event Cancellation) and Wave 5 (`F06` Check-in & Dashboard). Landing the final `tickets` (all 5 statuses + `used_at` + `(event_id, status)` index) and `payment_jobs` (partial index `WHERE done_at IS NULL`) migrations here guarantees Waves 4 and 5 require zero schema migrations. Concentrating seat reservation, capacity updates, and payment polling inside `apps/api/src/domain/tickets/` under global lock order `events → payment_jobs → tickets` prevents overselling (`R07`), capacity underflow (`R03`), late-gateway status overwrites (`R11`), and `40P01` deadlocks.

### Scope

**Included:**
- Final migration `apps/api/migrations/003_tickets_and_payment_jobs.sql` creating `tickets` and `payment_jobs` with all constraints and indexes required through `F06`.
- Simulated gateway module `apps/api/src/domain/gateway/simulated-gateway.ts` (`scheduleGateway` with default delay profiles `2.0–4.0 s` / `30.0–39.0 s` and test-only `GATEWAY_FAST_MS` override).
- Transactional ticket write boundary `apps/api/src/domain/tickets/` (`reserve-seat.ts`, `update-capacity.ts`, `payment-poller.ts`, `index.ts`) honoring `scripts/check-guards.mjs` (`ALLOWED_TICKET_DOMAIN_FILES`) and strict `client`-only queries inside `BEGIN...COMMIT`.
- Poller lifecycle integration in `apps/api/src/app.ts` (`startPoller` option + `onClose` drain hook) and `apps/api/src/server.ts` (`startPoller: true`), plus `pg.Pool` sizing validation in `apps/api/src/db/pool.ts` (`max: 35`).
- Backend routes: extend `GET /api/events` with `availableSeats`; extend `PATCH /api/organizer/events/:id` with `capacity` delegated to `updateCapacity`; add `apps/api/src/routes/purchases.ts` (`POST /api/events/:id/purchases`, `GET /api/me/tickets`).
- Frontend UI: extend `StorefrontPage.tsx` (`availableSeats`, 16-digit card purchase form for signed-in participants, `Ingressos esgotados` when `0`), add `MyTicketsPage.tsx` (`/meus-ingressos` with PT-BR status labels and check-in codes), and extend `EventManagePage.tsx` with `Lotação` (`capacity`).
- Update `F02` integration assertions in `events.test.ts` and `organizer-events.test.ts` to reflect `availableSeats` and `capacity` edits, add `F03` unit/integration/concurrency/poller tests, and add `scripts/e2e/steps/30-purchases.sh`.

**Excluded (owned by later features):**
- Partner REST routes `/api/partner/*` (`F04` — will call `reserveSeat` with `userId = null` and read `tickets`).
- Event cancellation endpoint/UI and `cancel-event.ts` (`F05` — will add `apps/api/src/domain/tickets/cancel-event.ts` without editing `reserve-seat.ts` or `index.ts`).
- Ticket check-in (`check-in.ts`) and organizer event dashboard (`F06`).

### Assumptions & Project Conventions
- **Zero new npm dependencies (Ponytail):** Uses existing `fastify`, `pg`, `zod`, `node:crypto`, React, and Vitest.
- **ADR-001 mechanical guard compliance:** `scripts/check-guards.mjs` restricts non-test files inside `apps/api/src/domain/tickets/` to `reserve-seat.ts`, `update-capacity.ts`, `payment-poller.ts`, `cancel-event.ts`, `check-in.ts`, and `index.ts`. Pure gateway scheduling therefore lives in `apps/api/src/domain/gateway/simulated-gateway.ts`.
- **Wave 4 zero-conflict boundary:** `F05` will add `apps/api/src/domain/tickets/cancel-event.ts` as a standalone file; `F03` does not require downstream features to edit `apps/api/src/domain/tickets/index.ts`.
- **IDs & check-in codes:** `tickets.id` uses `generateId("tkt")` (`tkt_<16hex>`); `payment_jobs.id` uses `generateId("job")` (`job_<16hex>`). `tickets.code` is an 8-character uppercase alphanumeric string drawn with `crypto.randomInt` from `23456789ABCDEFGHJKLMNPQRSTUVWXY` (unambiguous uppercase characters; omits `Z` so `ZZZZZZZZ` reserved by the Evaluator Flow can never collide, while `31^8 ≈ 8.5 × 10^11` combinations prevent collisions, backed by `UNIQUE (code)`).
- **Card privacy (`ADR-002`):** Full 16-digit `cardNumber` (`^\d{16}$`) is validated in memory before opening any DB connection, never logged, and never stored; only `card_last4` (`CHAR(4)`) is stored on `payment_jobs`.
- **Poller opt-in in `buildApp`:** `buildApp({ pool, startPoller })` defaults `startPoller` to `false` so existing `app.inject` unit/integration suites do not spawn background timers or race against `GATEWAY_FAST_MS=50` assertions; `server.ts` passes `startPoller: true`, and `app.addHook("onClose", ...)` drains the in-flight poller cycle before `pool.end()`.
- **Storefront post-purchase navigation:** After a `202` purchase on `/`, the SPA navigates to `/meus-ingressos` where the participant immediately sees the newly created `pendente` ticket (event name, status `pendente`, unique `code`) and can reload the page within `≤ 5 s` to observe `confirmado`.

---

## 2. Architecture Impact

### Affected Components
- `apps/api/migrations/003_tickets_and_payment_jobs.sql` — final relational schema for `tickets` and `payment_jobs`.
- `apps/api/src/db/pool.ts` — pool sizing (`max: 35`) sized for 30 concurrent reservations + active poller + session lookups.
- `apps/api/src/domain/gateway/simulated-gateway.ts` — deterministic outcome + randomized bounded delay calculator.
- `apps/api/src/domain/tickets/{reserve-seat,update-capacity,payment-poller,index}.ts` — single write boundary for `tickets` and `events.capacity`.
- `apps/api/src/app.ts` & `apps/api/src/server.ts` — poller startup and graceful `onClose` drain.
- `apps/api/src/routes/{events,purchases,organizer-events}.ts` — HTTP surfaces for availability, purchase, participant tickets, and capacity updates.
- `apps/web/src/{api.ts,App.tsx}` & `apps/web/src/pages/{StorefrontPage,MyTicketsPage,EventManagePage}.tsx` — participant and organizer web flows.
- `scripts/e2e/steps/30-purchases.sh` & `AGENTS.md` — E2E regression step and artifact map.

```mermaid
flowchart TD
  Participant["Participant Browser"] -->|"GET /api/events"| EventsRoute["routes/events.ts"]
  Participant -->|"POST /api/events/:id/purchases + GET /api/me/tickets"| PurchasesRoute["routes/purchases.ts"]
  Organizer["Organizer Browser"] -->|"PATCH /api/organizer/events/:id"| OrgRoute["routes/organizer-events.ts"]

  PurchasesRoute -->|"requireParticipant"| SessionAuth["plugins/session-auth.ts"]
  PurchasesRoute -->|"reserveSeat()"| ReserveSeat["domain/tickets/reserve-seat.ts"]
  ReserveSeat -->|"scheduleGateway(last4)"| Gateway["domain/gateway/simulated-gateway.ts"]
  OrgRoute -->|"updateCapacity()"| UpdateCap["domain/tickets/update-capacity.ts"]
  EventsRoute -->|"computeAvailableSeats()"| TicketIndex["domain/tickets/index.ts"]

  Poller["domain/tickets/payment-poller.ts (100ms recursive setTimeout)"] -->|"FOR UPDATE SKIP LOCKED"| PaymentJobs[("payment_jobs")]
  Poller -->|"WHERE status = 'pending'"| Tickets[("tickets")]

  ReserveSeat -->|"1. FOR UPDATE"| Events[("events")]
  ReserveSeat -->|"2. INSERT"| Tickets
  ReserveSeat -->|"3. INSERT run_at = now() + make_interval"| PaymentJobs
  UpdateCap -->|"1. FOR UPDATE"| Events
  UpdateCap -->|"2. COUNT pending + confirmed"| Tickets
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Seat concurrency & write boundary (`ADR-001`, `R03`, `R07`) | Pessimistic `SELECT ... FOR UPDATE` on `events` inside `READ COMMITTED` transactions using exclusively transaction `client` in `apps/api/src/domain/tickets/` (`reserveSeat`, `updateCapacity`) | `SERIALIZABLE` with retries, or denormalized `occupied_seats` column on `events` | Serializes concurrent writes per event for ~1–3 ms, trading extreme single-event write throughput for exact `5 × 202` + `25 × 409` determinism and single source of truth |
| Simulated async gateway & race-free cancellation (`ADR-002`, `R06`, `R08`, `R11`) | Persist `payment_jobs` in the reservation transaction with SQL `now() + make_interval(secs => $delaySecs)`, fast range `2.0–4.0 s`, slow range `30.0–39.0 s`, and in-process `100 ms` recursive `setTimeout` `SKIP LOCKED` poller updating `tickets WHERE status = 'pending'` + unconditional `done_at` | In-memory `setTimeout` timers or external Redis queue | Adds one table and a `100 ms` indexed poll query, gaining crash/restart durability, multi-instance safety, `p100 < 5 s` fast confirmations, and zero `40P01` deadlocks |
| Atomic `PATCH` with `capacity` (`R03`, `ADR-001`) | When `PATCH /api/organizer/events/:id` includes `capacity`, delegate the entire update (including optional `name`, `startsAt`, `location`, `priceCents`) to `updateCapacity` in one `FOR UPDATE` transaction; keep non-capacity `PATCH` on the existing single-statement path | Update non-capacity fields in `organizer-events.ts` then call `updateCapacity` separately | Prevents partial persistence (e.g., mutating `priceCents` when `capacity < occupied` fails with `409`) while keeping all `capacity =` SQL strictly inside `domain/tickets/` |
| Pool sizing (`ADR-001` open item) | Increase `pg.Pool` `max` from `20` to `35` (keeping `connectionTimeoutMillis: 10_000`, `lock_timeout: 5_000`, `idle_in_transaction_session_timeout: 15_000`) | Keep `max: 20` or set `max: 100` | Fits a 30-request simultaneous burst + active poller + session lookups without pool-queue stalls, while staying safely under PostgreSQL's default `max_connections = 100` even with test and app pools coexisting |
| Poller lifecycle in `buildApp` (`ADR-002`, `ADR-003`) | `buildApp({ pool, startPoller = false })`; `server.ts` passes `startPoller: true`; Fastify `onClose` hook awaits `poller.stop()` before `pool.end()` | Unconditionally start poller on every `buildApp({ pool })` call | Avoids leaked timers in `app.inject` tests that omit `app.close()` and prevents `GATEWAY_FAST_MS=50` from racing synchronous `pending` assertions unless a test explicitly enables the poller |

---

## 4. Component Overview

### Database (`apps/api/migrations/`)

| Migration File | Tables Affected | Operation | Notes |
|---|---|---|---|
| `apps/api/migrations/003_tickets_and_payment_jobs.sql` | `tickets`, `payment_jobs` | `CREATE TABLE`, `CREATE INDEX` | Final schema migration for the entire MVP (Waves 4–5 add zero migrations) |

### Backend (`apps/api/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/src/db/pool.ts` | Modified | PostgreSQL connection pool | Raise `max` to `35` while keeping `connectionTimeoutMillis: 10_000` and `lock_timeout: 5_000` for 30x concurrency bursts |
| `apps/api/src/domain/gateway/simulated-gateway.ts` | New | Simulated payment rules (`ADR-002`) | Validate 4-digit ending, map `0001`/`0003` → `confirmed` and `0002`/`0004`/others → `declined`, draw random ms in `[2000, 4000]` or `[30000, 39000]`, support `GATEWAY_FAST_MS` override |
| `apps/api/src/domain/tickets/index.ts` | New | Shared ticket types, occupancy helper & barrel | Export `TicketStatus`, `TicketRow`, `computeAvailableSeats`, `countOccupiedSeats`, and re-export `reserveSeat` and `updateCapacity` |
| `apps/api/src/domain/tickets/reserve-seat.ts` | New | Transactional seat reservation (`ADR-001`, `R06`, `R07`) | Reject non-16-digit PAN pre-transaction; lock `events` `FOR UPDATE`; enforce `published` and `occupied < capacity`; insert `tickets` (`pending`, snapshot `price_cents`, unique `code`) and `payment_jobs` (`run_at` in SQL) using only transaction `client` |
| `apps/api/src/domain/tickets/update-capacity.ts` | New | Transactional capacity & event edit (`ADR-001`, `R03`) | Lock owned `events` row `FOR UPDATE`, reject `cancelled` (`409`), stale `startsAt` (`422`), or `capacity < occupied` (`409`), and atomically persist `capacity` plus optional accompanying edit fields |
| `apps/api/src/domain/tickets/payment-poller.ts` | New | Recursive `SKIP LOCKED` gateway worker (`ADR-002`, `R08`, `R11`) | Export `processDuePaymentJobs` (`LIMIT 10`, `WHERE status = 'pending'`, unconditional `done_at`) and `startPaymentPoller` (`100 ms` recursive `setTimeout`, `try/catch` logging, `stop()` draining active cycle) |
| `apps/api/src/app.ts` | Modified | Fastify factory | Accept `startPoller?: boolean` and `pollerPollMs?: number`; start poller when enabled and register async `onClose` hook calling `poller.stop()` |
| `apps/api/src/server.ts` | Modified | Production entrypoint | Pass `startPoller: true` to `buildApp` so live server runs poller in default mode and drains it via `app.close()` before `pool.end()` |
| `apps/api/src/routes/events.ts` | Modified | Public storefront API (`R02`, `R05`) | Left-join `tickets` (`pending`, `confirmed`) to include `availableSeats` via `computeAvailableSeats` on every published event |
| `apps/api/src/routes/purchases.ts` | New | Participant purchase & tickets routes (`R06`–`R09`) | Autoloaded plugin inside `requireParticipant` scope providing `POST /api/events/:id/purchases` and `GET /api/me/tickets` |
| `apps/api/src/routes/organizer-events.ts` | Modified | Organizer event edit (`R03`) | Add optional `capacity` to `patchSchema`; delegate `PATCH` requests containing `capacity` to `updateCapacity` |

### Frontend (`apps/web/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/web/src/api.ts` | Modified | Typed HTTP client helpers | Add `availableSeats` to `PublicEvent`, add `capacity` to `patchEvent` input, add `TicketStatus`, `ParticipantTicket`, `PurchaseResponse`, `purchaseTicket`, and `listMyTickets` |
| `apps/web/src/pages/StorefrontPage.tsx` | Modified | Public & participant storefront (`/`, `R05`–`R07`) | Render `availableSeats`, show `Ingressos esgotados` when `availableSeats === 0` (or on `409 sold_out`), prompt login for visitors, and provide 16-digit card purchase form for participants navigating to `/meus-ingressos` on `202` |
| `apps/web/src/pages/MyTicketsPage.tsx` | New | Participant tickets view (`/meus-ingressos`, `R09`) | Load `GET /api/me/tickets`, map statuses to exact PT-BR labels (`pendente`, `confirmado`, `recusado`, `cancelado`, `estornado`), render event name and unique check-in `code` |
| `apps/web/src/pages/EventManagePage.tsx` | Modified | Organizer management page (`/organizador/eventos/:id`, `R03`) | Expose `Lotação` input (`id="m-capacity"`), submit `capacity` alongside event fields in `patchEvent`, surface `409`/`422` error messages |
| `apps/web/src/App.tsx` | Modified | Root router & state wiring | Pass `user` and `status` to `StorefrontPage` and mount `MyTicketsPage` on `/meus-ingressos` |

### Harness & Docs

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `scripts/e2e/steps/30-purchases.sh` | New | Default-mode E2E regression (`30-` prefix) | Verify `0001` confirmation `≤ 5 s`, `0002` and `0004` seat hold/release, 30x concurrency burst (`5 × 202` + `25 × 409`), capacity edit rules, historical price snapshot, and poller recovery across API restart |
| `AGENTS.md` | Modified | Repository map | Document `F03` domain/routes/pages modules in Mapa de Artefatos |

---

## 5. API Contracts

### Endpoint 1: List Published Events (Extended)
- **Method:** `GET`
- **Path:** `/api/events`
- **Authentication:** None (public; cookies and `X-Api-Key` ignored)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| *(none)* | - | - | - | Query parameters/body unused |

**Request Example:**
```json
{}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `events` | `array` | Published events ordered by `starts_at ASC, id ASC` |
| `events[].id` | `string` | Event ID (`evt_<16hex>`) |
| `events[].name` | `string` | Event name |
| `events[].startsAt` | `string` | ISO-8601 UTC timestamp |
| `events[].location` | `string` | Event location |
| `events[].priceCents` | `integer` | Current ticket price in BRL cents |
| `events[].availableSeats` | `integer` | `capacity - COUNT(pending + confirmed)` (`0` when sold out) |

**Response Example:**
```json
{
  "events": [
    {
      "id": "evt_9f3a1c0b7d2e4a55",
      "name": "Show do Bar do Zé",
      "startsAt": "2027-03-10T22:00:00.000Z",
      "location": "Bar do Zé, Rua A, 100",
      "priceCents": 10000,
      "availableSeats": 2
    }
  ]
}
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `internal_error` | `500` | Unexpected database error |

---

### Endpoint 2: Create Storefront Ticket Purchase
- **Method:** `POST`
- **Path:** `/api/events/:id/purchases`
- **Authentication:** Cookie `catraca_session` via `requireParticipant` (`participant` role only)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `:id` (param) | `string` | Yes | Non-empty path segment | Target event ID |
| `cardNumber` | `string` | Yes | Exact 16 ASCII digits `/^\d{16}$/` | Simulated payment card number (never persisted in full) |

**Request Example:**
```json
{
  "cardNumber": "4000000000000001"
}
```

**Response (Success — `202`):**

| Field | Type | Description |
|---|---|---|
| `ticketId` | `string` | Created ticket ID (`tkt_<16hex>`) |
| `code` | `string` | Unique 8-char uppercase alphanumeric check-in code |
| `eventId` | `string` | Purchased event ID |
| `priceCents` | `integer` | Snapshot of `events.price_cents` at purchase instant |
| `status` | `string` | Always `"pending"` on creation |
| `createdAt` | `string` | ISO-8601 UTC creation timestamp |

**Response Example:**
```json
{
  "ticketId": "tkt_51xq9a0b3c4d7e8f",
  "code": "K7Q2M9XA",
  "eventId": "evt_9f3a1c0b7d2e4a55",
  "priceCents": 10000,
  "status": "pending",
  "createdAt": "2026-12-01T22:15:00.000Z"
}
```

**Error Codes (evaluated in strict order `401/403 → 422 → 404 → 409`):**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing, expired, or invalid `catraca_session` cookie (or `X-Api-Key` without session) |
| `forbidden` | `403` | Authenticated user has role `organizer` instead of `participant` |
| `invalid_request` | `422` | Malformed JSON, missing `cardNumber`, non-string, or not matching `/^\d{16}$/` (zero DB writes) |
| `event_not_available` | `404` | Event does not exist or has status `draft` or `cancelled` |
| `sold_out` | `409` | `occupied >= capacity` (`message: "Ingressos esgotados."`) |

---

### Endpoint 3: List Current Participant's Tickets ("Meus ingressos")
- **Method:** `GET`
- **Path:** `/api/me/tickets`
- **Authentication:** Cookie `catraca_session` via `requireParticipant` (`participant` role only)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| *(none)* | - | - | - | Scoped strictly to `request.user.id` |

**Request Example:**
```json
{}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `tickets` | `array` | Tickets where `tickets.user_id = session.userId` ordered by `created_at DESC, id DESC` |
| `tickets[].ticketId` | `string` | Ticket ID (`tkt_<16hex>`) |
| `tickets[].code` | `string` | Unique 8-char check-in code |
| `tickets[].eventId` | `string` | Event ID |
| `tickets[].eventName` | `string` | Current name of the event |
| `tickets[].eventStartsAt` | `string` | ISO-8601 event start timestamp |
| `tickets[].eventLocation` | `string` | Event location |
| `tickets[].priceCents` | `integer` | Historical snapshot price paid at purchase time |
| `tickets[].status` | `string` | `"pending" \| "confirmed" \| "declined" \| "cancelled" \| "refunded"` |
| `tickets[].createdAt` | `string` | ISO-8601 ticket creation timestamp |

**Response Example:**
```json
{
  "tickets": [
    {
      "ticketId": "tkt_51xq9a0b3c4d7e8f",
      "code": "K7Q2M9XA",
      "eventId": "evt_9f3a1c0b7d2e4a55",
      "eventName": "Show do Bar do Zé",
      "eventStartsAt": "2027-03-10T22:00:00.000Z",
      "eventLocation": "Bar do Zé, Rua A, 100",
      "priceCents": 10000,
      "status": "confirmed",
      "createdAt": "2026-12-01T22:15:00.000Z"
    }
  ]
}
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` | `401` | Missing/invalid participant session |
| `forbidden` | `403` | Authenticated user is `organizer` |

---

### Endpoint 4: Edit Owned Event Including Capacity (Extended)
- **Method:** `PATCH`
- **Path:** `/api/organizer/events/:id`
- **Authentication:** Cookie `catraca_session` via `registerOrganizerScope` + `findOwnedEventOr404` (`R13`)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `name` | `string` | Optional* | Trimmed length `1..120` | Event name |
| `startsAt` | `string` | Optional* | ISO-8601 with offset/`Z`, strictly `> now()` | Future start datetime |
| `location` | `string` | Optional* | Trimmed length `1..200` | Event location |
| `priceCents` | `integer` | Optional* | Integer `1..100_000_000` | Price for future purchases only (`R03`) |
| `capacity` | `integer` | Optional* | Integer `1..1_000_000`, `>= occupied` (`R03`) | Total seat capacity |

*\*At least one of the five fields must be provided (`{}` returns `422 invalid_request`).*

**Request Example:**
```json
{
  "priceCents": 15000,
  "capacity": 3
}
```

**Response (Success — `200`):**

| Field | Type | Description |
|---|---|---|
| `id` .. `updatedAt` | `EventJson` | Full updated organizer Event JSON (`id`, `name`, `startsAt`, `location`, `capacity`, `priceCents`, `status`, `cancelledAt`, `createdAt`, `updatedAt`) |

**Response Example:**
```json
{
  "id": "evt_9f3a1c0b7d2e4a55",
  "name": "Show do Bar do Zé",
  "startsAt": "2027-03-10T22:00:00.000Z",
  "location": "Bar do Zé, Rua A, 100",
  "capacity": 3,
  "priceCents": 15000,
  "status": "published",
  "cancelledAt": null,
  "createdAt": "2026-11-28T20:00:00.000Z",
  "updatedAt": "2026-12-01T22:20:00.000Z"
}
```

**Error Codes (evaluated in strict order `401/403 → 404 → 422 → 409`):**

| Code | HTTP Status | Description |
|---|---|---|
| `unauthorized` / `forbidden` | `401` / `403` | Visitor/partner key (`401`) or participant (`403`) |
| `event_not_found` | `404` | Nonexistent or foreign organizer's event (`R13`) |
| `invalid_request` | `422` | Empty body, malformed JSON, past `startsAt`, `priceCents <= 0`, or `capacity < 1` / non-integer / `> 1_000_000` |
| `event_cancelled` | `409` | Event status is `cancelled` (`R11`) |
| `capacity_below_occupied` | `409` | Requested `capacity < COUNT(pending + confirmed)` under `FOR UPDATE` (`R03`); entire `PATCH` rolls back |

---

## 6. Data Model

### Table: `tickets`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`tkt_<16hex>`) |
| `event_id` | `text` | No | - | FK to `events(id)` |
| `user_id` | `text` | Yes | - | FK to `users(id)` for storefront purchases; `NULL` for Partner API (`F04`) |
| `buyer_email` | `text` | No | - | Buyer email (`user.email` on storefront, `buyerEmail` on Partner API) |
| `code` | `text` | No | - | Unique 8-char uppercase alphanumeric check-in code |
| `price_cents` | `integer` | No | - | Snapshot of `events.price_cents` at purchase time (`R03`, `R12`) |
| `status` | `text` | No | `'pending'` | `'pending' \| 'confirmed' \| 'declined' \| 'cancelled' \| 'refunded'` |
| `used_at` | `timestamptz` | Yes | - | Check-in timestamp (`NULL` until `F06` check-in; backs `checkedIn`) |
| `created_at` | `timestamptz` | No | `now()` | Creation instant |
| `updated_at` | `timestamptz` | No | `now()` | Last status transition instant |

**Indexes:**

| Index Name | Columns | Type | Purpose |
|---|---|---|---|
| `tickets_code_key` | `code` | unique btree | Fast check-in lookup (`F06`) and uniqueness enforcement (`R09`) |
| `idx_tickets_event_status` | `event_id, status` | btree | Occupancy count (`R05`, `R07`), batch cancellation (`F05`), and dashboard aggregation (`F06`) |
| `idx_tickets_user_created` | `user_id, created_at DESC` | btree (partial `WHERE user_id IS NOT NULL`) | Participant "Meus ingressos" listing (`GET /api/me/tickets`) |

**Constraints:**

| Constraint | Type | Definition | Purpose |
|---|---|---|---|
| `tickets_pkey` | PRIMARY KEY | `id` | Unique ticket identity |
| `tickets_event_fk` | FOREIGN KEY | `event_id REFERENCES events(id)` | Referential integrity |
| `tickets_user_fk` | FOREIGN KEY | `user_id REFERENCES users(id)` | Optional participant link |
| `tickets_code_key` | UNIQUE | `code` | Unique check-in code (`R09`) |
| `tickets_price_chk` | CHECK | `price_cents > 0` | Historical price validity |
| `tickets_status_chk` | CHECK | `status IN ('pending', 'confirmed', 'declined', 'cancelled', 'refunded')` | Complete 5-status lifecycle |

---

### Table: `payment_jobs`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`job_<16hex>`) |
| `ticket_id` | `text` | No | - | Unique FK to `tickets(id)` (1 gateway job per ticket) |
| `outcome` | `text` | No | - | Scheduled gateway outcome (`'confirmed' \| 'declined'`) |
| `card_last4` | `text` | Yes | - | Last 4 digits only (`^\d{4}$`); full 16-digit PAN is never stored (`ADR-002`) |
| `run_at` | `timestamptz` | No | - | Scheduled execution time computed in PostgreSQL SQL |
| `done_at` | `timestamptz` | Yes | - | Completion timestamp set unconditionally by poller |
| `created_at` | `timestamptz` | No | `now()` | Job creation instant |

**Indexes:**

| Index Name | Columns | Type | Purpose |
|---|---|---|---|
| `idx_payment_jobs_due` | `run_at` | partial btree (`WHERE done_at IS NULL`) | Cheap `100 ms` polling of pending jobs only (`ADR-002`) |

**Constraints:**

| Constraint | Type | Definition | Purpose |
|---|---|---|---|
| `payment_jobs_pkey` | PRIMARY KEY | `id` | Unique job identity |
| `payment_jobs_ticket_fk` | FOREIGN KEY | `ticket_id REFERENCES tickets(id) ON DELETE CASCADE` | Referential integrity |
| `payment_jobs_ticket_key` | UNIQUE | `ticket_id` | Guarantees at most one job per ticket |
| `payment_jobs_outcome_chk` | CHECK | `outcome IN ('confirmed', 'declined')` | Valid gateway outcomes |
| `payment_jobs_last4_chk` | CHECK | `card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'` | Prevents accidental storage of full PAN in `card_last4` |

**Migration `apps/api/migrations/003_tickets_and_payment_jobs.sql`:**
```sql
CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL CONSTRAINT tickets_event_fk REFERENCES events(id),
  user_id TEXT CONSTRAINT tickets_user_fk REFERENCES users(id),
  buyer_email TEXT NOT NULL,
  code TEXT NOT NULL CONSTRAINT tickets_code_key UNIQUE,
  price_cents INTEGER NOT NULL CONSTRAINT tickets_price_chk CHECK (price_cents > 0),
  status TEXT NOT NULL DEFAULT 'pending' CONSTRAINT tickets_status_chk CHECK (
    status IN ('pending', 'confirmed', 'declined', 'cancelled', 'refunded')
  ),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tickets_event_status ON tickets (event_id, status);
CREATE INDEX idx_tickets_user_created ON tickets (user_id, created_at DESC) WHERE user_id IS NOT NULL;

CREATE TABLE payment_jobs (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL CONSTRAINT payment_jobs_ticket_fk REFERENCES tickets(id) ON DELETE CASCADE
    CONSTRAINT payment_jobs_ticket_key UNIQUE,
  outcome TEXT NOT NULL CONSTRAINT payment_jobs_outcome_chk CHECK (outcome IN ('confirmed', 'declined')),
  card_last4 TEXT CONSTRAINT payment_jobs_last4_chk CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  run_at TIMESTAMPTZ NOT NULL,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_payment_jobs_due ON payment_jobs (run_at) WHERE done_at IS NULL;
```

---

## 7. Testing Strategy

Automated tests run via `./scripts/gates.sh` against isolated `catraca_test` (where `gates.sh` sets `GATEWAY_FAST_MS=50` by default, while default-mode timing tests explicitly pass `{ GATEWAY_FAST_MS: undefined }` to exercise real `2.0–4.0 s` delays). Live regression runs via `./scripts/e2e-evaluator-flow.sh` against `./scripts/up.sh` with zero delay overrides.

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/domain/gateway/simulated-gateway.test.ts` | Unit | `scheduleGateway` | 100% of card-ending rules & env overrides |
| `apps/api/src/domain/tickets/reserve-seat.test.ts` | Integration & Concurrency | Schema constraints, `reserveSeat`, `updateCapacity`, `computeAvailableSeats` | 100% of `ADR-001`, `R03`, `R05`, `R07` invariants |
| `apps/api/src/domain/tickets/payment-poller.test.ts` | Integration & Worker | `processDuePaymentJobs`, `startPaymentPoller` | Default-mode `p100 < 5 s`, restart durability, dual-poller `SKIP LOCKED`, `R11` guard, error resilience |
| `apps/api/src/routes/purchases.test.ts` | Integration (`app.inject`) | `POST /api/events/:id/purchases`, `GET /api/me/tickets` | Validation, RBAC, isolation, 30x HTTP burst |
| `apps/api/src/routes/events.test.ts` | Integration (`app.inject`) | `GET /api/events` | Updated `availableSeats` field & occupancy reflection |
| `apps/api/src/routes/organizer-events.test.ts` | Integration (`app.inject`) | `PATCH /api/organizer/events/:id` | Capacity increase/reduction, atomic rollback, price snapshot |
| `scripts/e2e/steps/30-purchases.sh` | Live E2E (`curl`) | Full stack in default gateway mode | End-to-end purchase, `0001`/`0002`/`0004`, 30x burst, restart recovery |

### `simulated-gateway.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `maps card endings to outcomes and bounded default delays` | Samples `0001`, `0002`, `0003`, `0004`, `9999` with empty env (`GATEWAY_FAST_MS` unset) | `0001` → `confirmed` in `[2000, 4000]`; `0002`/`9999` → `declined` in `[2000, 4000]`; `0003` → `confirmed` in `[30000, 39000]`; `0004` → `declined` in `[30000, 39000]` |
| `applies GATEWAY_FAST_MS override across all endings` | Passes `{ GATEWAY_FAST_MS: "25" }` | Outcomes unchanged; `delayMs === 25` for fast and slow cards |

### `reserve-seat.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `enforces tickets and payment_jobs schema constraints and indexes` | Inserts invalid status, `price_cents = 0`, duplicate `code`, 16-digit `card_last4`; queries `pg_indexes` | Constraint errors (`23514`, `23505`); `used_at` column, `idx_tickets_event_status`, and partial `idx_payment_jobs_due` exist |
| `rejects non-16-digit card numbers before touching DB` | Calls `reserveSeat` with `"123"`, `""`, `"400000000000000a"`, `"4000 0000 0000 0001"` | Returns `{ ok: false, reason: "invalid_card" }`; zero rows in `tickets` and `payment_jobs` |
| `reserves pending ticket for participant and partner channels without storing full PAN` | Calls `reserveSeat` with `userId = "usr_part"` and `userId = null` | Both persist `status = 'pending'`, snapshot `price_cents`, unique 8-char `code`, `payment_jobs.card_last4` = 4 chars, full PAN absent across all columns |
| `enforces exact 5 accepted and 25 sold_out across 3 rounds of 30 concurrent calls` | Runs `Promise.all` of 30 `reserveSeat` calls on 3 fresh 5-seat events | Each round returns `5` `ok: true` and `25` `sold_out`, zero errors, `COUNT(pending + confirmed) = 5` |
| `serializes concurrent purchases against updateCapacity without violating capacity` | Fires 15 concurrent `reserveSeat` calls in parallel with `updateCapacity(..., capacity: 3)` on a 10-seat event | Final `COUNT(pending + confirmed) <= events.capacity` in every iteration; if `occupied > 3` won first, `updateCapacity` returns `capacity_below_occupied` |

### `payment-poller.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `resolves multiple default-mode 0001 purchases with p100 < 5000ms` | Creates 5 `0001` reservations with `{ GATEWAY_FAST_MS: undefined }` and runs `startPaymentPoller` (`100 ms`) | All 5 transition to `confirmed` and `done_at IS NOT NULL` with max elapsed time `< 5000 ms` |
| `releases seat when 0002 or 0004 job declines` | Reserves 1-seat event with `0004` (`availableSeats === 0`), advances/processes job | Ticket becomes `declined`, `availableSeats` returns to `1`, subsequent reservation succeeds |
| `recovers overdue jobs after simulated API restart` | Creates `0003` job, stops poller, advances `run_at` to `now() - interval '1 second'`, starts fresh poller | Ticket transitions to `confirmed` and `done_at` is populated |
| `runs two concurrent poller instances without duplicate updates and preserves cancelled/refunded` | Pre-populates 20 due jobs (including tickets already set to `cancelled` and `refunded`) with 2 pollers polling at `10 ms` | `pending` tickets transition once, `cancelled`/`refunded` tickets remain unchanged, all 20 jobs get `done_at IS NOT NULL` |
| `survives transient query error and drains active cycle on stop` | Injects one failing query cycle then restores DB; invokes `stop()` mid-cycle | Error logged, next tick processes due job, `stop()` resolves only after active cycle completes |

### `purchases.test.ts`, `events.test.ts` & `organizer-events.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `storefront purchase happy path and my tickets isolation` | Participant A and newly registered Participant B buy tickets; partner row (`user_id = null`) inserted | `202` on purchase; `/api/me/tickets` returns only caller's own tickets; after `POST /api/auth/logout` both endpoints return `401` |
| `purchase validation, RBAC, and unavailable event errors` | Tests visitor (`401`), partner key (`401`), organizer (`403`), bad JSON / `"123"` (`422`), draft/cancelled/missing (`404`), full event (`409`) | Exact status codes and error codes; zero orphan rows |
| `30 concurrent HTTP POST /api/events/:id/purchases on 5-seat events (2 rounds)` | Fires 30 concurrent `app.inject` requests per round | Exactly `5 × 202` and `25 × 409` (`sold_out`) per round |
| `GET /api/events includes accurate availableSeats` | Updates existing `F02` key assertion in `events.test.ts` + adds pending/confirmed/declined seat math check | Exact keys `["availableSeats", "id", "location", "name", "priceCents", "startsAt"]`; `declined` does not occupy a seat |
| `PATCH /api/organizer/events/:id enforces capacity >= occupied atomically and preserves ticket price snapshots` | Updates `F02` strip-capacity assertions in `organizer-events.test.ts`; sells ticket at `4990`, attempts `{ capacity: 1, priceCents: 9990 }` when 2 occupied, then `{ capacity: 3, priceCents: 9990 }`, then sells new ticket | Reduction returns `409 capacity_below_occupied` with `price_cents` still `4990`; valid increase returns `200`; old ticket keeps `4990` and new ticket snapshots `9990` |
