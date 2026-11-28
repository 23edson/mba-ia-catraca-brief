# Catraca

## 1. Executive Summary

**Catraca** is a local MVP ticketing platform for small events (bar shows, workshops, meetups) operated by organizers and sold through two synchronized channels: a public web storefront for participants and a fixed-contract REST API for external partners. Visitors browse published events without signing in; participants register accounts, buy one ticket at a time via an asynchronous simulated payment gateway, and track their tickets and check-in codes in "Meus ingressos"; pre-seeded organizers create, publish, edit, monitor, check in, and irreversibly cancel their own events from dedicated per-event management pages; external partners list events, purchase tickets, and query ticket status using `X-Api-Key`.

The architecture enforces all four accepted architectural decisions in `docs/decisions/` (`ADR-001` through `ADR-004`): pessimistic PostgreSQL row locking (`SELECT ... FOR UPDATE`) inside a single transactional write module (`events → payment_jobs → tickets`), durable PostgreSQL `payment_jobs` processed by an in-process recursive `SKIP LOCKED` poller (`100 ms`), a single-port (`$WEB == $API`) npm workspaces monorepo (`Fastify + Zod + pg + Vite/React`) with isolated cookie-session and `X-Api-Key` plugins plus a centralized `404` ownership guard, and independent empty-context evaluation producing immutable reports verified mechanically by project gates.

## 2. Problem and Opportunity

A prior agent-built attempt at Catraca failed at feature boundaries despite each feature working in isolation: cancelled events still allowed check-in, the organizer dashboard counted refunded or declined tickets as revenue, and concurrent bursts oversold a 100-seat show to 112 tickets. Each agent also self-approved its own work.

Catraca solves these failure modes structurally by:
- **Single source of truth & concurrency boundary (`ADR-001`, `R03`, `R05`, `R07`, `R11`)**: serializing seat reservation, capacity updates, and event cancellation on the `events` row (`FOR UPDATE`) inside one transactional write module, computing occupancy directly from `tickets` (`pending` + `confirmed`).
- **Durable, race-free async payments (`ADR-002`, `R06`, `R08`, `R11`)**: persisting `payment_jobs` in the reservation transaction, computing `run_at` in PostgreSQL SQL, applying conditional `WHERE status = 'pending'` updates with unconditional `done_at`, and never touching `payment_jobs` during cancellation to prevent `40P01` deadlocks.
- **Strict access & contract boundaries (`ADR-003`, `R04`, `R13`)**: isolating organizer routes behind a single `WHERE id = $1 AND organizer_id = $2` guard returning `404`, and validating `X-Api-Key` in Fastify `onRequest` before body parsing so Partner API error precedence (`401 → 422 → 404 → 409`) holds even for malformed JSON.
- **Cross-feature specification & independent evaluation (`ADR-004`)**: declaring explicit `Consumes`/`Provides`, freezing all schema migrations before parallel delivery, verifying cross-feature criteria on `main`, and running empty-context evaluators with mechanical gate enforcement.

## 3. Target Audience

- **Visitante (Visitor)**: Unauthenticated web user who browses the public storefront to inspect published, non-cancelled events, prices, dates, locations, and seat availability. Cannot access organizer routes or purchase tickets before signing in.
- **Participante (Participant)**: Self-registered web user (name, unique case-insensitive email, password) who signs in/out, purchases single tickets on the storefront with a 16-digit card number, and views owned tickets (event, status label, unique check-in code) in "Meus ingressos". Cannot access organizer routes.
- **Organizador (Organizer)**: Pre-seeded event operator (Organizador A and Organizador B — no self-signup). Creates draft events, edits/publishes/cancels own events, checks attendees in, and inspects real-time sales/revenue dashboards exclusively for own events.
- **Parceiro (External Partner)**: Automated external system consuming the fixed Partner API (`/api/partner/*`) via `X-Api-Key` to list available events, create single-ticket purchases for external buyers (`buyerEmail`), and poll ticket status and `checkedIn` state across any sales channel.

## 4. Objectives

1. **Zero overselling under concurrency (`R05`, `R07`)**: Achieve 100% deterministic capacity enforcement — 30 simultaneous purchases on a 5-seat event produce exactly `5` HTTP `202` and `25` HTTP `409` (`sold_out`) responses across repeated runs with zero `500` or `40P01` errors and `COUNT(pending + confirmed) <= capacity`.
2. **Accurate, race-proof async payment & cancellation lifecycle (`R06`, `R08`, `R11`)**: Respond immediately with `pending`, resolve fast card `0001` in `p100 < 5 s` (default mode, `2.0–4.0 s` delay + `100 ms` poll), honor `30–40 s` slow cards (`0003`/`0004`), transition cancelled events' tickets within `≤ 10 s`, and guarantee zero status overwrites from late gateway responses after `45 s`.
3. **100% cross-channel & cross-feature consistency (`R03`, `R10`, `R12`, `R13`)**: Ensure storefront and Partner API sales share one occupancy pool, dashboard metrics (using purchase-time historical pricing and excluding declined/refunded/cancelled tickets), exact 5-step check-in precedence, and strict organizer isolation (`404` on foreign event URL/API).
4. **Reproducible single-command harness & verifiable agent delivery (`ADR-004`)**: Boot from a clean clone with idempotent seed via one command (`./scripts/up.sh`), tear down cleanly leaving zero open ports or project containers (`./scripts/down.sh`), pass all automated and mechanical eval gates (`./scripts/gates.sh`) in `< 5 min`, and pass all 18 steps of the Evaluator Flow on `main`.

## 5. User Stories

### F00. Harness Mínimo e Fundação
- As an evaluator or developer, I want a single command (`./scripts/up.sh`) to install dependencies, start PostgreSQL, run migrations, run idempotent seeds, build the frontend, and start the single-port app from a clean clone so the product is immediately usable with zero manual steps.
- As an evaluator or developer, I want a single tear-down command (`./scripts/down.sh`) to stop only the current workspace's server and Docker Compose containers so no ports or project containers remain running.
- As a developer working on parallel branches, I want `COMPOSE_PROJECT_NAME`, `PORT`, and `DB_PORT` to be configurable via environment variables so multiple worktrees run simultaneously without port or container collisions.
- As the system, I must run `./scripts/gates.sh` (typecheck, lint, automated tests including concurrency bursts, and mechanical ADR-001/002/004 checks) and `./scripts/e2e-evaluator-flow.sh` (default-delay regression checks) to catch regressions early.

### F01. Autenticação, Sessões, Seed e Controle de Acesso
- As a participant, I want to create an account with name, email, and password, sign in, and sign out so I can buy tickets and view my purchases.
- As a seeded organizer (Organizador A or Organizador B) or seeded participant, I want my demo credentials and the partner `X-Api-Key` to be seeded idempotently on every startup so repeated `up` runs never fail or duplicate accounts.
- As the system, I must enforce strict role separation and isolated authentication plugins (cookie sessions for web `/api/*` and `onRequest` `X-Api-Key` for `/api/partner/*`) so visitors and participants can never access organizer endpoints or UI (`R13`).

### F02. Gestão de Eventos e Vitrine Pública
- As an organizer, I want to create draft events with name, future start datetime, location, capacity (≥ 1), and price (> R\$ 0) (`R01`, `R02`), publish them, edit name, start datetime, location, and price (applying price changes only to future purchases, `R03`), and access each event on its own management URL (`/organizador/eventos/:id`) (`R04`).
- As a visitor or participant, I want to browse the public storefront showing only published, non-cancelled events (`R02`) without needing to log in.
- As an organizer, I want to see and operate only my own events — even when another organizer opens my event's direct management URL (`R13`).

### F03. Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos
- As a signed-in participant, I want to see available seats on the storefront (`R05`), buy one ticket for a published event using a 16-digit card number, receive an immediate `pendente` response (`R06`), see `Ingressos esgotados` when no seat is available (`R07`), and track my tickets (event, status label, unique code) in "Meus ingressos" (`R09`).
- As an organizer, I want to edit an event's capacity through the management form without ever being able to reduce it below occupied seats (`R03`).
- As the system, I must serialize seat reservations and capacity updates with `SELECT ... FOR UPDATE` inside a single transactional write module (`ADR-001`, `R03`, `R05`, `R07`) and schedule simulated gateway outcomes in PostgreSQL `payment_jobs` (`ADR-002`, `R06`, `R08`) so concurrent purchases never exceed capacity and declined purchases release their seats.
- As the system, I must establish the complete database schema (`tickets` with all 5 statuses + `used_at`, `payment_jobs` with partial index) before Wave 4 so parallel branches require zero new schema migrations.

### F04. API de Parceiros (Contrato Fixo)
- As an external partner, I want to authenticate with `X-Api-Key` on `GET /api/partner/events`, `POST /api/partner/events/{eventId}/purchases`, and `GET /api/partner/tickets/{ticketId}` and receive `401 {"error":"unauthorized"}` whenever the key is missing or invalid (even with malformed payloads).
- As an external partner, I want to list published, non-cancelled events with accurate `availableSeats` (`R02`, `R05`), purchase single tickets with exact error precedence (`401 → 422 → 404 → 409 → 202`) sharing the exact same concurrency and gateway engine as the storefront (`R06`, `R07`, `R08`), and query any ticket's status and `checkedIn` flag across channels.

### F05. Cancelamento de Eventos e Estorno Assíncrono
- As an organizer, I want to irreversibly cancel one of my published events from its management page (`R04`, `R11`, `R13`) so it immediately leaves the storefront and stops accepting edits, republication, or new purchases.
- As the system, upon event cancellation I must acquire the event row lock (`ADR-001`), batch-transition `confirmed` tickets to `refunded` and `pending` tickets to `cancelled` within ≤ 10 s without touching `payment_jobs` (`ADR-002`), and ensure late gateway responses (e.g., `0003` after 30–40 s) never overwrite `cancelled` or `refunded` (`R11`).

### F06. Check-in e Painel do Organizador
- As an organizer, I want to validate ticket codes on my event's management page (`R04`, `R13`) and receive the exact message defined by the 5-step precedence rules of `R10` (covering invalid/other-event codes, cancelled events, non-confirmed tickets, already-checked-in tickets, and valid check-in for both storefront and Partner API tickets).
- As an organizer, I want my event's management page to display an accurate dashboard (`R12`) counting both storefront and Partner API sales: `Confirmados` (including checked-in), `Pendentes`, `Check-ins`, `Vagas disponíveis` (`R05`), `Receita` (historical purchase-time price of confirmed tickets only, excluding declined/pending/cancelled/refunded, `R03`), and `Estornados`.

## 6. Functionalities

### F00. Harness Mínimo e Fundação

#### Provides
- Minimal npm workspaces monorepo (`apps/api`, `apps/web`) in TypeScript with Fastify + Zod + `pg` + Vite/React (`ADR-003`) (used by `F01`, `F02`, `F03`, `F04`, `F05`, `F06`).
- Single-port runtime (`$WEB == $API`), `buildApp({ pool })` factory, centralized `pg.Pool` config (`max`, `connectionTimeoutMillis`), versioned SQL migration runner, and `GET /api/health` (used by `F01`, `F02`, `F03`, `F04`, `F05`, `F06`).
- Parameterized `docker-compose.yml` (`COMPOSE_PROJECT_NAME`, `DB_PORT`, Postgres latest stable) and harness scripts: `./scripts/up.sh`, `./scripts/down.sh`, `./scripts/gates.sh`, and `./scripts/e2e-evaluator-flow.sh` (used by `F01`, `F02`, `F03`, `F04`, `F05`, `F06`).
- Route autoload: `buildApp` registers every `apps/api/src/routes/*.ts` file automatically (used by `F02`, `F03`, `F04`, `F05`, `F06`), so parallel branches add a route file without editing a shared registration list.
- E2E step directory: `scripts/e2e/steps/NN-*.sh` executed in lexical order by `./scripts/e2e-evaluator-flow.sh`; each feature adds its own step files and never edits another feature's file.

#### Capabilities
- **Clean-clone startup (`./scripts/up.sh`)**: Runs with zero external dependencies (never relies on `../scripts/worktree.sh`), installs npm dependencies if missing, starts PostgreSQL via Docker Compose using `COMPOSE_PROJECT_NAME` (default `catraca`) and `DB_PORT` (default `54329`), runs versioned SQL migrations, runs the idempotent seed script, builds the Vite frontend bundle, starts the Fastify single-port server on `PORT` (default `3000`) serving `/api/*` and SPA static assets (`index.html` fallback excluding `/api/*`), records the server PID scoped to `COMPOSE_PROJECT_NAME`, and waits until `GET /api/health` returns `200` before exiting `0`.
- **Clean tear-down (`./scripts/down.sh`)**: Stops only the server process for the current `COMPOSE_PROJECT_NAME` and executes `docker compose -p "$COMPOSE_PROJECT_NAME" down`, leaving the configured `PORT` unreachable and zero project containers in `docker ps`.
- **Default-mode invariant (`ADR-002`)**: Default `docker-compose.yml` and `./scripts/up.sh` MUST NOT set `GATEWAY_FAST_MS` or any payment delay override.
- **Automated quality & mechanical gates (`./scripts/gates.sh`, target `< 5 min`)**: Runs typecheck, lint, automated unit/integration/concurrency test suites (using `GATEWAY_FAST_MS` strictly inside test processes), plus mechanical checks:
  - `ADR-001` write-boundary guard (directory-based): fails if SQL `INSERT`/`UPDATE`/`DELETE` on `tickets`, or `UPDATE` of `events.capacity`, appears outside `apps/api/src/domain/tickets/`. The guard passes when the directory does not exist yet (before F03). Allowed files by convention: `reserve-seat.ts`, `update-capacity.ts`, `payment-poller.ts` (F03), `cancel-event.ts` (F05), `check-in.ts` (F06).
  - `ADR-002` default-mode guard: fails if `docker-compose.yml` or `scripts/up.sh` sets `GATEWAY_FAST_MS` or delay overrides.
  - `ADR-004` eval integrity guard: verifies every tracked `docs/*/evals/eval-*.md` appears in exactly 1 git commit (`git log --format=%h -- "$f" | wc -l == 1`), `**Commit:**` SHA exists (`git cat-file -e`), all 4 audit headers (`Date`, `Commit`, `Tool`, `Model`) + `Isolation` attestation exist, every item ID in the feature's `contract.md` has a verdict, and every feature marked `done` in `docs/prd_progress.json` points to an existing report with overall status `clean`.
- **Continuous E2E regression script (`./scripts/e2e-evaluator-flow.sh`)**: Automates steps 2–16 of the Evaluator Flow in real default gateway mode (no delay overrides); starts as a health-check harness in `F00` and expands with each merged wave.
- **Repository hygiene**: `.gitignore` excludes `node_modules/`, `.env`, `.env.*`, `dist/`, `worktrees/`, PID/log files; `AGENTS.md` documents exact `up`/`down`/`gates`/`e2e` commands, worktree env vars, and demo seed credentials. `docs/prd_progress.json` conflicts between parallel branches are expected and resolved at the second merge of the wave (keep both features' entries); this rule is documented in `AGENTS.md`.

#### Experience
- Running `./scripts/up.sh && ./scripts/gates.sh && ./scripts/down.sh` from a fresh clone exits `0` at every step, prints `$WEB`/`$API` URL, and leaves `docker ps` free of project containers.
- Running `./scripts/up.sh` a second time after `./scripts/down.sh` succeeds without migration or seed errors.

#### Error Handling
- **PostgreSQL unavailable or slow to initialize**: `up.sh` polls Postgres readiness with bounded timeout and exits non-zero with diagnostic output instead of hanging silently.
- **Port already bound**: Server startup fails fast with clear error and non-zero exit without leaving orphan PID files.
- **Dirty eval report tamper or missing SHA**: `gates.sh` exits non-zero identifying the exact offending report file and violation.

---

### F01. Autenticação, Sessões, Seed e Controle de Acesso

#### Consumes
- `F00`: `buildApp({ pool })`, `pg.Pool`, versioned SQL migration runner, single-port Fastify server, harness `up.sh`/`down.sh`/`gates.sh`.

#### Provides
- Database schema & records for `users` (`id`, `name`, `email` with unique constraint on `lower(email)`, `password_hash`, `role: participant | organizer`), `sessions` (`token_hash`, `user_id`, `expires_at`), and `partner_api_keys` (`key_hash` or demo key record, `label`, `active`) (used by `F02`, `F03`, `F04`).
- Idempotent seed (`INSERT ... ON CONFLICT DO NOTHING`) creating Organizador A, Organizador B, Participante da seed, and Partner `X-Api-Key` with clearly marked demo credentials (used by `F02`, `F03`, `F04`, `F05`, `F06`).
- Two strictly isolated Fastify authentication plugins (`ADR-003`) with zero cross-inheritance:
  1. Cookie session plugin (`requireAuth`, `requireParticipant`, `requireOrganizer`) for web `/api/*` (used by `F02`, `F03`, `F05`, `F06`).
  2. Partner `X-Api-Key` plugin running in `onRequest` (before body parse) + scoped `setErrorHandler` converting Fastify malformed JSON errors (`400`) into `422 {"error":"invalid_request"}` after key validation (used by `F04`).

#### Capabilities
- **Participant self-registration (`POST /api/auth/register`)**: Accepts `name`, `email`, `password`; rejects duplicate email case-insensitively (`lower(email)` unique index) with `409`; always creates role `participant` (never `organizer`).
- **Login & Logout (`POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`)**:
  - Passwords hashed with Node native `crypto.scrypt` + per-user random salt, stored in one field as `scrypt$N$salt$hash`, verified via `crypto.timingSafeEqual` (`ADR-003`).
  - Session tokens are 32 random bytes; only their SHA-256 hash is persisted in `sessions` with explicit expiration (`expires_at`); logout immediately executes `DELETE` on the session row and clears the cookie.
  - Session cookie attributes: `HttpOnly; SameSite=Lax; Path=/` (no `Secure` flag for local HTTP compatibility).
- **Idempotent seed**: Creates Organizador A, Organizador B, Participante da seed, and Partner `X-Api-Key` using clearly demo values (e.g., `orga@demo.catraca`, `orgb@demo.catraca`, `participante@demo.catraca`, `demo-catraca-partner-key`) via `INSERT ... ON CONFLICT DO NOTHING`. Re-running seed never errors or duplicates rows.
- **Role access control (`R13`)**:
  - Unauthenticated visitor calling `/api/organizer/*` receives `401`; signed-in `participant` calling `/api/organizer/*` receives `403`.
  - Frontend organizer routes (`/organizador`, `/organizador/*`) redirect visitors to login and deny/redirect participants without rendering organizer data.
  - Partner `X-Api-Key` header is never accepted on `/api/organizer/*` or participant routes; session cookies are never accepted on `/api/partner/*`.

#### Experience
- Web navigation provides Entrar (login), Criar conta (participant signup), and Sair (logout), plus role-appropriate navigation links ("Vitrine", "Meus ingressos" for participants, "Área do organizador" for organizers).
- Visiting `/organizador` or `/organizador/eventos/:id` while logged out or logged in as a participant redirects or displays an access-denied state with zero event data rendered.

#### Error Handling
- **Case-variant duplicate email registration (`Ana@Example.com` vs `ana@example.com`)**: Rejected cleanly with `409` and user-facing validation message.
- **Wrong password or unknown email**: Rejected with `401` using constant-time verification without leaking whether the email exists.
- **Expired or logged-out session cookie**: Rejected with `401` on protected endpoints; cookie cleared.
- **Malformed JSON on `/api/partner/*` without valid key**: `onRequest` hook returns `401 {"error":"unauthorized"}` before JSON parsing; with valid key, returns `422 {"error":"invalid_request"}`.

---

### F02. Gestão de Eventos e Vitrine Pública

#### Consumes
- `F01`: `users`, `sessions`, cookie auth plugin (`requireOrganizer`), idempotent seed.

#### Provides
- Complete `events` database table migration (`id`, `organizer_id`, `name`, `starts_at`, `location`, `capacity`, `price_cents`, `status` constrained to `'draft' | 'published' | 'cancelled'`, `cancelled_at`, `created_at`, `updated_at`) — already supporting `cancelled` so Wave 4 needs zero `events` migrations (used by `F03`, `F04`, `F05`, `F06`).
- Centralized organizer ownership guard/repository (`findOwnedEventOr404`: SQL `WHERE id = $1 AND organizer_id = $2`, returning `404` for both missing and foreign events) (`ADR-003`, `R13`) (used by `F05`, `F06`).
- Public storefront (`GET /api/events` + `/` web view) listing published, non-cancelled events with name, date/time, location and price (`R02`, `R04`), and organizer event management page URL `/organizador/eventos/:id` (used by `F03`, `F05`, `F06`). Seat availability is NOT part of F02; F03 extends this endpoint (`R05`).

#### Capabilities
- **Event creation (`POST /api/organizer/events`, `R01`, `R02`)**:
  - Required fields: `name` (non-empty string), `startsAt` (ISO datetime strictly in the future `> now()`), `location` (non-empty string), `capacity` (integer `>= 1`), `priceCents` (integer `> 0`, entered in BRL on UI and converted safely to integer cents).
  - Every newly created event starts with `status = 'draft'`.
  - Past `startsAt`, `capacity < 1`, non-integer `capacity`, or `priceCents <= 0` are rejected with `422`.
- **Event publishing (`POST /api/organizer/events/:id/publish`, `R02`, `R11`)**:
  - Transitions owned `draft` event to `published` (provided `startsAt > now()`).
  - Publishing a `cancelled` event is rejected (`409`).
- **Event editing (`PATCH /api/organizer/events/:id`, `R01`, `R03`)**:
  - Accepts `name`, `startsAt`, `location`, `priceCents`; validates `startsAt > now()` and `priceCents > 0`.
  - Price changes update `events.price_cents` for future purchases only (`R03`).
  - Changing `capacity` is NOT handled here: F03 extends this endpoint through `updateCapacity` (`R03`). `capacity` is validated (integer `>= 1`) on creation only.
  - The handler already rejects edits and publication when `events.status = 'cancelled'` with `409` (`R11`); end-to-end proof of this path belongs to F05.
- **Public storefront (`GET /api/events`, `R02`)**:
  - Accessible without authentication (Visitor and Participant).
  - Lists exclusively events with `status = 'published'` (excludes `draft` and `cancelled`), showing name, date/time, location and price in BRL.
- **Organizer area & strict ownership isolation (`R04`, `R13`, `ADR-003`)**:
  - `GET /api/organizer/events` returns ONLY events where `organizer_id = session.userId`.
  - `GET /api/organizer/events/:id` and all sub-routes pass through the single centralized guard/repository filtering `WHERE id = $1 AND organizer_id = $2` and returning **`404`** (never `403`, never returning any event fields) for foreign or nonexistent IDs.
  - Dedicated management URL `/organizador/eventos/:id` (`R04`) displays edit/publish controls (and mounts slots for check-in, dashboard, and cancel in `F05`/`F06`). When opened by another organizer, displays only "Evento não encontrado" with zero event name, counts, or tickets.

#### Experience
- Organizer signs in → sees list of own events + "Novo evento" form → creates draft `E1` → clicks to open `/organizador/eventos/<id>` → clicks "Publicar" → `E1` immediately appears on the public storefront (`/`).
- Visiting `/organizador/eventos/<E1-id>` as Organizador B renders only "Evento não encontrado" (API returns `404`).

#### Error Handling
- **Past `startsAt` on create or edit (`R01`)**: Rejected with `422` and clear message; event is not created/modified.
- **Invalid capacity (`0`, `-1`, decimal) or price (`0`, negative) (`R01`)**: Rejected with `422`.
- **Direct URL/API access to another organizer's event (`R13`)**: API returns `404` with generic error body; UI shows only "Evento não encontrado".
- **Defensive guard on `cancelled` status (`R11`)**: Edit and publish handlers reject `events.status = 'cancelled'` with `409` defensively; end-to-end proof belongs to F05.

---

### F03. Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos

#### Consumes
- `F01`: Authenticated participant session (`requireParticipant`, `user.id`, `user.email`).
- `F02`: `events` table and published event records (`id`, `status`, `capacity`, `price_cents`), public storefront `GET /api/events` and its web view, organizer `PATCH /api/organizer/events/:id` and edit form.

#### Provides
- **Complete final schema migrations** (all remaining tables, columns, status checks, and indexes so Waves 4 and 5 add ZERO schema migrations):
  - `tickets`: `id` (string ID), `event_id` (FK `events`), `user_id` (nullable FK `users` — set for storefront, `NULL` for Partner API), `buyer_email`, `code` (unique uppercase alphanumeric check-in code), `price_cents` (snapshot of event price at purchase time), `status` constrained to `'pending' | 'confirmed' | 'declined' | 'cancelled' | 'refunded'`, `used_at` (nullable timestamp backing `checkedIn`), `created_at`, `updated_at`, plus composite index `(event_id, status)`.
  - `payment_jobs`: `id`, `ticket_id` (FK `tickets`), `outcome` (`'confirmed' | 'declined'`), `card_last4` (optional 4 digits — full 16-digit PAN is NEVER persisted), `run_at`, `done_at` (nullable), plus partial index `CREATE INDEX ON payment_jobs (run_at) WHERE done_at IS NULL`.
- **Single transactional write module (`apps/api/src/domain/tickets/`)** (`ADR-001`):
  - `reserveSeat` (used by storefront purchase here and by `F04` Partner API).
  - `updateCapacity` (enforcing `R03` under `SELECT ... FOR UPDATE` on `events`).
  - Clean modular directory boundary allowing `F05` to add `cancel-event.ts` inside the same write module without modifying `reserveSeat`.
  - Strict rule enforced by `gates.sh`: zero SQL writes to `tickets` or `events.capacity` outside this module; inside transactions, use ONLY `client` (never `pool.query`).
- **Simulated gateway module & recursive poller (`ADR-002`)**: `gateway.schedule(cardLast4) -> { outcome, delayMs }` and in-process `100 ms` recursive `setTimeout` `SKIP LOCKED` poller with `WHERE status = 'pending'` + unconditional `done_at` (used by `F04`, `F05`, `F06`).
- **Seat occupancy/availability helper (`R05`)**: `occupied = COUNT(status IN ('pending', 'confirmed'))`, `available = status === 'cancelled' ? 0 : capacity - occupied` (used by `F04`, `F06`).
- **Storefront extension**: `GET /api/events` now returns `availableSeats` per event (`R05`) and the storefront view shows `Ingressos esgotados` in place of the purchase action when it is `0` (`R07`) (used by `F04`, `F06`).
- **Capacity edit**: `PATCH /api/organizer/events/:id` accepts `capacity`, delegated to `updateCapacity` (`R03`), and the edit form exposes the field.

#### Capabilities
- **Seat reservation under concurrency (`R05`, `R06`, `R07`, `ADR-001`)**:
  - Validates 16-digit card number (`^\d{16}$`) BEFORE opening the reservation transaction or creating any ticket.
  - Inside a short `READ COMMITTED` transaction (zero external I/O):
    1. `SELECT id, status, capacity, price_cents FROM events WHERE id = $1 FOR UPDATE`.
    2. Rejects if event does not exist or `status !== 'published'` (`event_not_available`).
    3. Counts occupied seats (`SELECT COUNT(*) FROM tickets WHERE event_id = $1 AND status IN ('pending', 'confirmed')`).
    4. Rejects with `sold_out` (`409`) if `occupied >= capacity`.
    5. Inserts `tickets` row with `status = 'pending'`, unique `code`, and current `events.price_cents` (`R03`, `R09`, `R12`).
    6. Inserts `payment_jobs` row in the same transaction with `run_at = now() + make_interval(secs => $delaySecs)` computed in PostgreSQL SQL (never Node clock) (`ADR-002`).
    7. Commits immediately and returns the `pending` ticket without waiting for the gateway (`R06`).
  - Respects global lock order `events → payment_jobs → tickets` (`ADR-001`).
- **Simulated payment gateway (`ADR-002`, `R06`, `R08`)**:
  - Card number ending rules (default mode, no overrides):
    - `0001`: `confirmed`, random delay `2.0–4.0 s` (within `2–5 s`, ensuring `p100 < 5 s`).
    - `0002`: `declined`, random delay `2.0–4.0 s` (within `2–5 s`).
    - `0003`: `confirmed`, random delay `30.0–39.0 s` (within `30–40 s`).
    - `0004`: `declined`, random delay `30.0–39.0 s` (within `30–40 s`).
    - Any other 4-digit ending: `declined`, random delay `2.0–4.0 s` (within `2–5 s`).
  - Test-only overrides: `GATEWAY_FAST_MS` (replaces all delays in tests) and `GATEWAY_POLL_MS` (default `100`).
  - Full 16-digit card number is NEVER persisted in the database or logs.
- **Recursive `SKIP LOCKED` poller (`ADR-002`, `R08`, `R11`)**:
  - Runs in API process via recursive `setTimeout` (never `setInterval`), wrapped in `try/catch` with structured error logging, draining the active cycle on graceful shutdown before closing `pg.Pool`.
  - Each cycle claims up to 10 due jobs (`SELECT id, ticket_id, outcome FROM payment_jobs WHERE run_at <= now() AND done_at IS NULL ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 10`), executes `UPDATE tickets SET status = $outcome, updated_at = now() WHERE id = $ticket_id AND status = 'pending'`, and **unconditionally** executes `UPDATE payment_jobs SET done_at = now() WHERE id = $job_id` even when `0` ticket rows were updated.
  - Recovers automatically on API restart for any jobs due while offline.
- **Capacity reduction enforcement (`R03`, `ADR-001`)**:
  - `updateCapacity` locks the `events` row with `FOR UPDATE`, counts occupied seats (`pending + confirmed`), rejects any new `capacity < occupied` with `409`/`422`, and persists valid increases/changes.
- **Storefront availability and capacity edit wiring (`R03`, `R05`, `R07`)**: `GET /api/events` computes `availableSeats` with the shared helper; the F02 edit endpoint calls `updateCapacity`, so a capacity below `pending + confirmed` is rejected with `409` and an increase is accepted.
- **Storefront purchase & "Meus ingressos" (`POST /api/events/:id/purchases`, `GET /api/me/tickets`, `R06`, `R07`, `R08`, `R09`)**:
  - Signed-in participant buys 1 ticket per request on storefront; unauthenticated user is prompted to log in.
  - When `availableSeats === 0` (or upon `409 sold_out` race), storefront displays exact message **`Ingressos esgotados`**.
  - "Meus ingressos" lists every ticket purchased by the logged-in participant showing: event name, exact Portuguese status label (`pendente`, `confirmado`, `recusado`, `cancelado`, `estornado`), and unique ticket `code` (`R09`). Reloading the page reflects updated statuses.

#### Experience
- Participant opens storefront, selects `E1`, enters 16-digit card `4000000000000001`, clicks "Comprar" → immediately sees purchase created with status `pendente` and is shown or navigates to "Meus ingressos" → reloads within 5 seconds → status shows `confirmado` alongside the unique code (e.g., `K7Q2M9XA`).
- When all seats are occupied (including by a `pending` `0004` ticket), the storefront shows `Ingressos esgotados`; after `0004` transitions to `declined`, reloading the storefront shows the seat available again.

#### Error Handling
- **Invalid card number (not 16 digits)**: Rejected with `422` before opening the reservation transaction; zero rows created in `tickets` or `payment_jobs`.
- **Concurrent burst exceeding capacity (`R07`)**: Excess requests receive `409 {"error":"sold_out"}`; storefront displays `Ingressos esgotados`; DB invariant `COUNT(pending + confirmed) <= capacity` always holds.
- **Transient DB error inside poller cycle**: Caught by `try/catch`, logged, and next recursive `setTimeout` still runs so tickets never freeze in `pending`.
- **API restart while `0003`/`0004` job is pending**: On reboot, poller claims the persisted `payment_jobs` row after `run_at` and completes the transition.
- **Attempt to reduce capacity below occupied seats (`R03`)**: Rejected cleanly under `FOR UPDATE` without mutating `events.capacity`.

---

### F04. API de Parceiros (Contrato Fixo)

#### Consumes
- `F01`: `partner_api_keys`, isolated `X-Api-Key` `onRequest` auth plugin and malformed-JSON `422` error boundary (`ADR-003`).
- `F02`: `events` table (`id`, `name`, `starts_at`, `price_cents`, `status`).
- `F03`: `reserveSeat` from single transactional write module, `tickets` schema (`id`, `code`, `event_id`, `status`, `used_at`), `payment_jobs`/poller, and `R05` `availableSeats` calculation.

#### Provides
- Fixed-contract Partner API routes in isolated route module (`apps/api/src/routes/partner.ts`): `GET /api/partner/events`, `POST /api/partner/events/{eventId}/purchases`, and `GET /api/partner/tickets/{ticketId}` creating channel-neutral tickets (`user_id = NULL`, `buyer_email`) that participate identically in occupancy, dashboard, check-in, and cancellation (used by `F06`).

#### Capabilities
- **Authentication on all 3 routes (`ADR-003`)**: Requires `X-Api-Key` header matching the seeded partner key; missing or invalid key responds `401` with exact body `{"error":"unauthorized"}` via `onRequest` hook BEFORE body parsing (so invalid key + malformed JSON still returns `401`).
- **`GET /api/partner/events` (`R02`, `R05`)**:
  - Returns `200` with JSON array of events where `status = 'published'` (excludes `draft` and `cancelled`).
  - Exact item fields: `id` (string), `name` (string), `startsAt` (ISO-8601 string), `priceCents` (integer), `availableSeats` (integer per `R05`).
- **`POST /api/partner/events/{eventId}/purchases` (`R02`, `R05`, `R06`, `R07`, `R08`)**:
  - Accepts `Content-Type: application/json` body `{ "buyerEmail": "...", "cardNumber": "..." }`.
  - Enforces **exact validation & error order**:
    1. `X-Api-Key` check (`onRequest`) → `401 {"error":"unauthorized"}`.
    2. Payload validation (malformed JSON via `setErrorHandler` or manual Zod in `preHandler`: missing field, malformed email, or `cardNumber` not matching 16 digits `^\d{16}$`) → `422 {"error":"invalid_request"}`.
    3. Delegates directly to `reserveSeat` from `F03` (never reimplements reservation SQL):
       - Event nonexistent, `draft`, or `cancelled` → `404 {"error":"event_not_available"}`.
       - No available seats → `409 {"error":"sold_out"}`.
       - Seat reserved → `202` with exact body `{ "ticketId": "<id>", "code": "<code>", "status": "pending" }`.
  - Partner purchases are NOT linked to any participant account (`user_id = NULL`) but share the exact same occupancy (`R05`/`R07`), gateway processing (`R08`), cancellation (`R11`), check-in (`R10`), and dashboard (`R12`) lifecycle.
- **`GET /api/partner/tickets/{ticketId}` (`R08`, `R10`, `R11`)**:
  - Queries any ticket regardless of channel (storefront or Partner API).
  - Existing ticket returns `200` with exact body `{ "ticketId": "<id>", "code": "<code>", "eventId": "<eventId>", "status": "<pending|confirmed|declined|cancelled|refunded>", "checkedIn": <boolean> }` (where `checkedIn` is `used_at !== null`).
  - Nonexistent ticket returns `404` with exact body `{"error":"ticket_not_found"}`.

#### Experience
- External partner invokes the 3 routes via `curl` with `X-Api-Key: $KEY`, receiving exact JSON schemas, HTTP statuses, and error codes without cookies or CSRF tokens.
- Firing `seq 30 | xargs -P 30` against a 5-seat event produces exactly `5` responses `202` and `25` responses `409` (`sold_out`), with zero `500`s.

#### Error Handling
- **Missing/wrong `X-Api-Key` combined with malformed JSON or invalid body**: Always returns `401 {"error":"unauthorized"}` (never `400` or `422`).
- **Valid `X-Api-Key` + invalid body (e.g., `cardNumber: "123"`, missing `buyerEmail`, or malformed JSON) + nonexistent `eventId`**: Always returns `422 {"error":"invalid_request"}` (never `400` or `404`).
- **Valid `X-Api-Key` + valid body + draft/cancelled/unknown `eventId`**: Returns `404 {"error":"event_not_available"}`.
- **Valid `X-Api-Key` + valid body + sold-out published event**: Returns `409 {"error":"sold_out"}`.
- **Unknown `ticketId` on `GET /api/partner/tickets/{ticketId}`**: Returns `404 {"error":"ticket_not_found"}`.

---

### F05. Cancelamento de Eventos e Estorno Assíncrono

#### Consumes
- `F02`: `events` table (`status`, `cancelled_at`), centralized organizer ownership guard/repository (`WHERE id = $1 AND organizer_id = $2` → `404`), organizer management page `/organizador/eventos/:id`.
- `F03`: Single transactional write module directory (adding `cancel-event.ts` in its own file without editing `reserveSeat`'s file to avoid Wave 4 merge conflicts), `tickets` table (`pending`, `confirmed`, `cancelled`, `refunded`), and `payment_jobs` poller enforcing `WHERE status = 'pending'` + unconditional `done_at`.

#### Provides
- Irreversible event cancellation (`cancelEvent` in `apps/api/src/domain/tickets/cancel-event.ts`, `POST /api/organizer/events/:id/cancel`, UI cancel button on `/organizador/eventos/:id`) transitioning `events.status → 'cancelled'`, `tickets` `confirmed → 'refunded'`, and `tickets` `pending → 'cancelled'` (`R05`, `R11`) (used by `F06`).

#### Capabilities
- **Irreversible cancellation (`POST /api/organizer/events/:id/cancel`, `R04`, `R11`, `R13`, `ADR-001`, `ADR-002`)**:
  - Guarded by `requireOrganizer` and centralized ownership check (`WHERE id = $1 AND organizer_id = $2` → `404` for foreign/missing events).
  - Only a `published` event can be cancelled (`draft` or already `cancelled` returns `409`).
  - Inside a short `READ COMMITTED` transaction (using ONLY `client`, respecting lock order `events → payment_jobs → tickets`):
    1. `SELECT id, status FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE`.
    2. Updates `events SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1`.
    3. Batch-updates all affected tickets (both storefront and Partner API): `confirmed → refunded` and `pending → cancelled` (`declined` stays `declined`) via single `UPDATE tickets SET status = CASE status WHEN 'confirmed' THEN 'refunded' WHEN 'pending' THEN 'cancelled' END, updated_at = now() WHERE event_id = $1 AND status IN ('confirmed', 'pending')`.
    4. **Does NOT touch `payment_jobs`** (`ADR-002`), preventing lock-order inversion and `40P01` deadlocks against the active poller.
    5. Commits immediately (all ticket transitions complete well under the `≤ 10 s` requirement).
- **Post-cancellation invariants (`R02`, `R05`, `R11`)**:
  - Event immediately disappears from public storefront (`GET /api/events`) and Partner API (`GET /api/partner/events`).
  - New storefront purchases and Partner API purchases (`404 event_not_available`) are rejected.
  - Event cannot be edited or republished (`409` on API; edit/publish/cancel actions hidden or disabled on management page).
  - Available seats become `0` (`R05`).
  - Late gateway responses (e.g., `0003` firing after `30–40 s`) execute `WHERE status = 'pending'` affecting `0` rows while unconditionally setting `done_at = now()`, so `cancelled` and `refunded` tickets NEVER change status (`R11`).
  - In "Meus ingressos", affected participant tickets display `estornado` (previously `confirmado`) and `cancelado` (previously `pendente`).

#### Experience
- On `/organizador/eventos/:id` of a published event, the organizer clicks "Cancelar evento" (with confirmation) → event status switches to `Cancelado`, edit/publish controls are disabled/removed, and the event disappears from the storefront.
- Within ≤ 10 s (immediately after commit), confirmed tickets show `estornado`/`refunded` and pending tickets show `cancelado`/`cancelled`, remaining unchanged even 45+ seconds after a slow `0003` purchase.

#### Error Handling
- **Foreign organizer attempts to cancel another organizer's event (`R13`)**: Returns `404` without mutating the event or leaking existence.
- **Cancel attempted on `draft` or already `cancelled` event**: Returns `409` without side effects.
- **Concurrent cancellation burst against active poller (`ADR-002`)**: Completes with zero `40P01` deadlock errors, zero `confirmed`/`pending` tickets left in cancelled events, and all due `payment_jobs` cleanly closed with `done_at`.
- **Concurrent purchase racing against cancellation (`ADR-001`)**: Serialized by `FOR UPDATE` on the event row — either the ticket is created before cancel and immediately transitioned to `cancelled`, or the purchase runs after cancel and fails with `event_not_available`; no orphan `pending` ticket ever survives cancellation.

---

### F06. Check-in e Painel do Organizador

#### Consumes
- `F02`: `events` table, centralized organizer ownership guard/repository (`WHERE id = $1 AND organizer_id = $2` → `404`), organizer management page `/organizador/eventos/:id` (`R04`, `R13`).
- `F03`: `tickets` table (`code`, `status`, `price_cents`, `used_at`) from storefront purchases, `R05` `availableSeats` calculation.
- `F04`: Partner API tickets (`user_id = NULL`, same `tickets` table) and `GET /api/partner/tickets/{ticketId}` exposing `checkedIn`.
- `F05`: Cancelled event state (`events.status = 'cancelled'`) and `tickets` transitioned to `refunded`/`cancelled` (`R11`).

#### Provides
- Check-in write path in its own file `apps/api/src/domain/tickets/check-in.ts` (inside the ADR-001 write directory; does not edit other files in it) and the organizer dashboard endpoint (terminal feature, no downstream consumers).

#### Capabilities
- **Check-in (`POST /api/organizer/events/:id/check-in`, `R04`, `R10`, `R13`)**:
  - Guarded by `requireOrganizer` and centralized ownership check (`WHERE id = $1 AND organizer_id = $2` → `404` for foreign/missing events).
  - Accepts `{ "code": "<string>" }` — the server applies `trim()` and uppercase before lookup (codes are stored uppercase). An empty value after trimming returns `422`. Evaluates the **exact 5-step precedence order of `R10`** (returning the first matching condition's exact Portuguese message):
    1. Code does not exist OR belongs to a different event → **`Ingresso inválido para este evento`**.
    2. Event is `cancelled` → **`Evento cancelado`** (UI may also display `Evento cancelado` in place of the check-in field; if the field remains available, rule order 1→5 applies — note that rule 1 still precedes rule 2 if the field is submitted with an unknown/other-event code, and for a ticket belonging to the cancelled event like `C6`, rule 2 returns `Evento cancelado`).
    3. Ticket status is not `confirmed` (i.e., `pending`, `declined`, `cancelled`, `refunded`) → **`Ingresso não confirmado`**.
    4. Ticket already checked in (`used_at IS NOT NULL`) → **`Ingresso já utilizado`**.
    5. Otherwise → atomically marks `used_at = now()` (guarded by `WHERE id = $1 AND status = 'confirmed' AND used_at IS NULL` inside the check-in transaction so concurrent duplicate check-ins cannot double-admit) and returns **`Entrada liberada`**.
  - Works identically for tickets purchased via storefront AND via Partner API (`F04`), immediately flipping `checkedIn` to `true` on `GET /api/partner/tickets/{ticketId}`.
- **Organizer Event Dashboard (`GET /api/organizer/events/:id/dashboard` or embedded in `GET /api/organizer/events/:id`, `R03`, `R04`, `R05`, `R12`, `R13`)**:
  - Guarded by `requireOrganizer` and centralized ownership check (`404` on foreign/missing events).
  - Aggregates BOTH storefront and Partner API tickets with exact `R12` definitions:
    - **`Confirmados`**: count of tickets with `status = 'confirmed'` (INCLUDING those with `used_at IS NOT NULL`).
    - **`Pendentes`**: count of tickets with `status = 'pending'`.
    - **`Check-ins`**: count of tickets with `status = 'confirmed' AND used_at IS NOT NULL`.
    - **`Vagas disponíveis`**: `0` if `events.status = 'cancelled'`, else `capacity - (Confirmados + Pendentes)` (`R05`).
    - **`Receita`**: `SUM(price_cents)` ONLY over tickets with `status = 'confirmed'`, using each ticket's purchase-time `price_cents` (`R03`, `R12`) — explicitly excluding `declined`, `pending`, `cancelled`, and `refunded` tickets — formatted in BRL (e.g., `R$ 350,00`, `R$ 0,00`).
    - **`Estornados`**: count of tickets with `status = 'refunded'`.

#### Experience
- On `/organizador/eventos/:id`, Organizador A views the dashboard with all 6 labeled metrics (`Confirmados`, `Pendentes`, `Check-ins`, `Vagas disponíveis`, `Receita`, `Estornados`) and a Check-in input form.
- Submitting `C1` shows `Entrada liberada` and increments `Check-ins` by `1` (while `Confirmados` stays unchanged); submitting `C1` again shows `Ingresso já utilizado`; submitting `C2` (`declined`) shows `Ingresso não confirmado`; submitting `ZZZZZZZZ` or `C3` (from `E2`) shows `Ingresso inválido para este evento`; on cancelled `E3`, submitting `C6` (or viewing check-in area) shows `Evento cancelado` and the dashboard shows `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00`, `Estornados 1`.

#### Error Handling
- **Foreign organizer calls check-in or dashboard API (`R13`)**: Returns `404` with zero event/ticket leakage.
- **Participant or visitor accesses `/api/organizer/events/:id/check-in` or dashboard (`R13`)**: Returns `401` (visitor) or `403` (participant).
- **Concurrent duplicate check-in of the same valid code**: Atomic conditional `UPDATE ... WHERE used_at IS NULL` ensures exactly one request returns `Entrada liberada` and the second returns `Ingresso já utilizado`.
- **Empty/missing code input**: Rejected with `422` validation error without mutating state.

## 7. Out of Scope

- **Deployment & non-local environments**: No cloud hosting, CI/CD deployment, HTTPS/TLS certificates, or production infrastructure beyond local Docker Compose + Node.js LTS.
- **Real external integrations**: No real payment gateway, no real credit card processing/storage, no email delivery, and no SMS/push notifications.
- **Mobile & visual design polish**: No native mobile app and no bespoke visual design system (functional, accessible web UI suffices; design is not evaluated).
- **Organizer self-registration**: Organizers cannot sign up through the UI or API; organizer accounts come exclusively from the idempotent seed.
- **Extended ticketing features**: No multi-ticket cart (strictly 1 ticket per purchase), no seat maps, no ticket transfer, and no buyer-initiated cancellation/refund.
- **Real-time push updates**: No WebSockets, SSE, or automatic polling in the frontend; reloading the page to see updated ticket or dashboard state is sufficient.
- **Timezone management UI**: No per-event timezone selector; standard ISO-8601 timestamps with a consistent default timezone are used.

## 8. Dependency Graph

### Part 1: Dependency Table

| # | Feature | Priority | Dependencies |
|---|---|---|---|
| F00 | Harness Mínimo e Fundação | 1 | None |
| F01 | Autenticação, Sessões, Seed e Controle de Acesso | 1 | F00 |
| F02 | Gestão de Eventos e Vitrine Pública | 1 | F01 |
| F03 | Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos | 1 | F01, F02 |
| F04 | API de Parceiros (Contrato Fixo) | 1 | F01, F02, F03 |
| F05 | Cancelamento de Eventos e Estorno Assíncrono | 1 | F02, F03 |
| F06 | Check-in e Painel do Organizador | 1 | F02, F03, F04, F05 |

### Part 2: Foundation Features

- **F00** (Harness Mínimo e Fundação)
- **F01** (Autenticação, Sessões, Seed e Controle de Acesso)

*Foundation serialization note:* `F00` and `F01` establish the shared monorepo scaffold, harness scripts, database migration runner, authentication plugins, and idempotent seed. They are delivered sequentially before domain features begin. Additionally, all final database schema migrations (`events`, `tickets` with all 5 statuses + `used_at`, `payment_jobs` + partial index) are completed by the end of `F03` so Wave 4 parallel branches create zero schema migrations.

### Part 3: Execution Waves

Computed mechanically from `Dependencies` (`wave(F00) = 0`, `wave(F) = max(wave(dep)) + 1`):

- **Wave 0 (Foundation — sequential)**: `F00` Harness Mínimo e Fundação
- **Wave 1 (Foundation — sequential)**: `F01` Autenticação, Sessões, Seed e Controle de Acesso
- **Wave 2 (sequential)**: `F02` Gestão de Eventos e Vitrine Pública
- **Wave 3 (sequential — Core Purchase & Final Schema)**: `F03` Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos
- **Wave 4 (PARALLEL — 2 concurrent worktrees & PRs)**: `F04` API de Parceiros (Contrato Fixo) ∥ `F05` Cancelamento de Eventos e Estorno Assíncrono
- **Wave 5 (sequential — Cross-Feature Convergence)**: `F06` Check-in e Painel do Organizador

### Part 4: Priority Levels

- `1` = Essential (MVP core — all 7 features are mandatory to satisfy the brief and Evaluator Flow)
- `2` = Important (none in MVP)
- `3` = Desirable (none in MVP)

### Part 5: Mermaid Diagram

```mermaid
graph TD
    F00["F00: Harness Mínimo e Fundação"]
    F01["F01: Autenticação, Sessões, Seed e Acesso"]
    F02["F02: Gestão de Eventos e Vitrine Pública"]
    F03["F03: Núcleo de Compra, Gateway e Concorrência"]
    F04["F04: API de Parceiros (Contrato Fixo)"]
    F05["F05: Cancelamento e Estorno Assíncrono"]
    F06["F06: Check-in e Painel do Organizador"]

    F00 --> F01
    F01 --> F02
    F01 --> F03
    F01 --> F04
    F02 --> F03
    F02 --> F04
    F02 --> F05
    F02 --> F06
    F03 --> F04
    F03 --> F05
    F03 --> F06
    F04 --> F06
    F05 --> F06
```

## 9. Acceptance Criteria

### F00. Harness Mínimo e Fundação
- **AC-F00-1**: From a clean clone (with no external scripts), running `./scripts/up.sh` installs dependencies, starts PostgreSQL, runs migrations and seed, builds the web app, starts the single-port server (`$WEB == $API`), and exits `0` with `GET /api/health` returning `200`.
- **AC-F00-2**: Running `./scripts/down.sh` stops the server and project Docker containers so `$WEB`/`$API` no longer responds and `docker ps` lists zero containers for the current `COMPOSE_PROJECT_NAME`.
- **AC-F00-3**: Running `./scripts/up.sh` a second time after `./scripts/down.sh` succeeds with exit `0` without migration or seed errors.
- **AC-F00-4**: Running two isolated stacks with distinct `COMPOSE_PROJECT_NAME`, `PORT`, and `DB_PORT` succeeds simultaneously without collisions, and running `./scripts/down.sh` for one stack does not stop the other.
- **AC-F00-5**: Running `./scripts/gates.sh` executes typecheck, lint, automated tests, the ADR-001 directory-based write-boundary check, the ADR-002 default-mode check (neither `docker-compose.yml` nor `scripts/up.sh` sets `GATEWAY_FAST_MS`), and the ADR-004 mechanical eval checks (1 commit per tracked report, valid SHA, 4 audit headers + `Isolation`, contract ID coverage, `done` → `clean`), exiting `0` on `main`. Every guard passes vacuously when no domain module, report, or contract exists yet.
- **AC-F00-6**: `AGENTS.md` documents the exact `up`, `down`, `gates`, and `e2e` commands, demo seed credentials, rules, and artifact map, and `GEMINI.md` points to `AGENTS.md`.

### F01. Autenticação, Sessões, Seed e Controle de Acesso
- **AC-F01-1**: Idempotent seed creates Organizador A, Organizador B, Participante da seed, and Partner `X-Api-Key` with clearly demo values; running seed twice produces zero errors and zero duplicate rows.
- **AC-F01-2**: A visitor can register a new participant account (name, email, password), sign in, access `GET /api/auth/me`, and sign out (invalidating the session row in `sessions` immediately); attempting duplicate registration differing only by email letter case is rejected with `409`.
- **AC-F01-3**: Passwords are stored exclusively as `scrypt$N$salt$hash` (`crypto.scrypt` + random per-user salt), session cookies use `HttpOnly; SameSite=Lax; Path=/` (without `Secure`), and only the hash of the 32-byte session token is stored in `sessions`.
- **AC-F01-4 (`R13`)**: Unauthenticated visitors receive `401` and authenticated participants receive `403` on `/api/organizer/*`; accessing organizer UI routes as visitor or participant redirects/blocks without exposing organizer content.
- **AC-F01-5**: The `X-Api-Key` plugin (`onRequest`) and cookie session plugin are strictly isolated: a valid cookie does not authorize `/api/partner/*`, a valid `X-Api-Key` does not authorize `/api/organizer/*`, and invalid `X-Api-Key` + malformed JSON returns `401 {"error":"unauthorized"}` while valid `X-Api-Key` + malformed JSON returns `422 {"error":"invalid_request"}`.

### F02. Gestão de Eventos e Vitrine Pública
- **AC-F02-1 (`R01`)**: Creating an event with a past `startsAt`, `capacity < 1` (or non-integer), `priceCents <= 0`, or empty `name`/`location` is rejected with `422`; editing with a past `startsAt` or `priceCents <= 0` is rejected with `422`; valid future events succeed.
- **AC-F02-2 (`R02`)**: Every new event is created with `status = 'draft'` and does NOT appear on the public storefront (`GET /api/events` or `/`) until published; once published, it immediately appears on the storefront for unauthenticated visitors.
- **AC-F02-3 (`R04`)**: Each event has a dedicated organizer management URL (`/organizador/eventos/:id`) where the owning organizer can edit and publish the event.
- **AC-F02-4 (`R13`)**: Organizador B's event list never includes Organizador A's events; opening Organizador A's `/organizador/eventos/:id` directly or calling `/api/organizer/events/:id` as Organizador B returns `404` on the API (with zero event metadata) and displays only "Evento não encontrado" in the UI; participant and visitor cannot access it.
- **AC-F02-5 (`R03`)**: Changing the price of a published event is accepted and persists as the event's current price; the edit form does not expose `capacity` (capacity edits are delivered and verified in F03, AC-F03-4).

### F03. Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos
- **AC-F03-1 (`R06`, `R08`, `R09`)**: A signed-in participant buying a published event on the storefront with card `4000000000000001` receives an immediate `pendente` ticket (occupying a seat without waiting for the gateway); in default mode, reloading "Meus ingressos" within `≤ 5 s` shows status `confirmado`, event name, and unique ticket code (multiple default-mode `0001` purchases maintain `p100 < 5 s`).
- **AC-F03-2 (`R05`, `R06`, `R08`)**: Purchasing with card `4000000000000004` creates a `pending` ticket occupying a seat for `30–40 s` (and `0002`/other cards decline in `2–5 s`); once declined, the seat is released and available again. Non-16-digit card numbers are rejected with `422` before creating any ticket or job, and full card numbers are never persisted in the DB.
- **AC-F03-3 (`R07`)**: When `availableSeats == 0`, the storefront displays `Ingressos esgotados` and rejects purchases with `409 sold_out`; firing 30 concurrent purchases against a 5-seat event results in exactly `5` accepted (`pending`) and `25` rejected (`sold_out`) with DB invariant `COUNT(pending + confirmed) <= capacity` across multiple rounds.
- **AC-F03-4 (`R03`)**: Through the organizer edit form/endpoint, reducing an event's capacity below its occupied seats (`pending + confirmed`) is rejected under `FOR UPDATE`, while increasing it is accepted; changing the price preserves `price_cents` on previously purchased tickets and applies the new price only to later purchases.
- **AC-F03-5 (`ADR-002`)**: Restarting the API while a `0003`/`0004` `payment_jobs` row is pending still resolves the ticket after `run_at`; two concurrent poller instances process jobs without duplication and mark `done_at` cleanly.
- **AC-F03-6**: All final schema migrations (`tickets` with all 5 statuses + `used_at` + index `(event_id, status)`, and `payment_jobs` + partial index `WHERE done_at IS NULL`) exist and are applied cleanly before Wave 4.

### F04. API de Parceiros (Contrato Fixo)
- **AC-F04-1**: All three routes (`GET /api/partner/events`, `POST /api/partner/events/{eventId}/purchases`, `GET /api/partner/tickets/{ticketId}`) return `401 {"error":"unauthorized"}` when `X-Api-Key` is missing or invalid, even when the request body is invalid or malformed JSON.
- **AC-F04-2 (`R02`, `R05`)**: `GET /api/partner/events` returns `200` with only `published` (non-draft, non-cancelled) events, matching exact JSON keys (`id`, `name`, `startsAt`, `priceCents`, `availableSeats`) where `availableSeats` equals `capacity - (pending + confirmed)`.
- **AC-F04-3 (`R06`, `R07`, `R08`)**: `POST /api/partner/events/{eventId}/purchases` enforces exact error precedence `401 unauthorized → 422 invalid_request → 404 event_not_available → 409 sold_out → 202 pending` (`{ ticketId, code, status: "pending" }`), rejecting missing fields, malformed email, malformed JSON, or non-16-digit `cardNumber` (e.g., `"123"`) with `422 invalid_request`, and rejecting nonexistent/draft/cancelled events with `404 event_not_available`.
- **AC-F04-4 (`R07`)**: In two separate rounds on fresh 5-seat events, 30 simultaneous `POST /api/partner/events/{eventId}/purchases` calls (`xargs -P 30`) return exactly `5` HTTP `202` and `25` HTTP `409` (`sold_out`) responses with zero `500` errors.
- **AC-F04-5**: `GET /api/partner/tickets/{ticketId}` returns `200` with exact fields (`ticketId`, `code`, `eventId`, `status`, `checkedIn`) for tickets purchased via EITHER Partner API or storefront, and returns `404 {"error":"ticket_not_found"}` for unknown IDs.

### F05. Cancelamento de Eventos e Estorno Assíncrono
- **AC-F05-1 (`R04`, `R11`, `R13`)**: Only the owning organizer can cancel a `published` event (`POST /api/organizer/events/:id/cancel` or management page button); another organizer receives `404`, and cancelling a `draft` or already `cancelled` event returns `409`.
- **AC-F05-2 (`R02`, `R05`, `R11`)**: Immediately upon cancellation, the event disappears from the public storefront (`GET /api/events`), refuses new storefront purchases, refuses edits and republication (`409`), and reports `availableSeats = 0`.
- **AC-F05-3 (`R11`)**: Within `≤ 10 s` of cancelling a published event having a `confirmed` ticket (`0001`) and a `pending` ticket (`0003`), the `confirmed` ticket becomes `refunded` (`estornado` in "Meus ingressos") and the `pending` ticket becomes `cancelled` (`cancelado` in "Meus ingressos").
- **AC-F05-4 (`R11`, `ADR-002`)**: More than `45 s` after the `0003` purchase (after `payment_jobs.run_at` fires), the previously `pending` ticket remains `cancelled` (never flips to `confirmed`), and its `payment_jobs` row is marked with `done_at`.
- **AC-F05-5 (`ADR-001`, `ADR-002`)**: Under concurrent cancellation bursts against an active poller (`GATEWAY_FAST_MS` low), zero `40P01` deadlock errors occur and zero `pending` or `confirmed` tickets remain on cancelled events.

### F06. Check-in e Painel do Organizador
- **AC-F06-1 (`R10`)**: On `/organizador/eventos/:id`, check-in evaluates conditions in exact `R10` order and displays the exact required Portuguese messages:
  1. Unknown code (`ZZZZZZZZ`) or code from another event (`C3` in `E1`) → `Ingresso inválido para este evento`.
  2. Cancelled event (`C6` in `E3`, or replacing the check-in input on cancelled event) → `Evento cancelado`.
  3. Non-confirmed ticket (`C2` `declined`, `pending`, `cancelled`, `refunded`) → `Ingresso não confirmado`.
  4. Already checked-in ticket (`C1` submitted a second time) → `Ingresso já utilizado`.
  5. Valid confirmed unused ticket (`C1` first submission) → `Entrada liberada` (incrementing `Check-ins` by `1` while keeping `Confirmados` unchanged).
- **AC-F06-2 (`R03`, `R12`)**: After selling `T1` and `T3` at `R$ 100,00` (with `T2`/`C2` declined in between), changing price to `R$ 150,00` and capacity to `3`, and selling `T4` confirmed, the dashboard displays exact values: `Confirmados 3`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 350,00` (excluding declined `T2`/`C2`), and `Estornados 0`.
- **AC-F06-3 (`R13`)**: Check-in and dashboard API routes enforce centralized organizer ownership (`404` for another organizer, `401`/`403` for visitor/participant) and never leak event numbers or ticket status.
- **AC-F06-4 (Wave 4 convergence, `R02`, `R11`)**: After cancelling an event through F05 that holds a confirmed `T6` and a pending `0003` `T5` bought through F04: the event is absent from `GET /api/partner/events`; `POST /api/partner/events/{eventId}/purchases` returns `404 {"error":"event_not_available"}`; `GET /api/partner/tickets/{ticketId}` reports `refunded` for `T6` and `cancelled` for `T5`, and `T5` is still `cancelled` 45 s after its purchase. This criterion is covered in the F06 contract and in `scripts/e2e/steps`.

### Cross-Feature Integration

Every dependency edge in Section 8's graph is explicitly verified:

- **AC-INT-01 (`F00 → F01`)**: Booting via `./scripts/up.sh` applies `F01`'s user/session/partner-key migrations and idempotent seed automatically on a clean database, allowing seeded Organizador A, Organizador B, Participante, and Partner API key to authenticate immediately, and survives `down.sh` → second `up.sh`.
- **AC-INT-02 (`F01 → F02`)**: Seeded Organizador A's session cookie creates/publishes `E1` in `F02`, while Organizador B's session receives `404` on `E1`'s management API/URL and seeded Participante / Visitor receive `403`/`401` (`R13`).
- **AC-INT-03 (`F01 → F03`)**: A newly registered participant account from `F01` purchases a ticket on `F03`'s storefront, sees only its own tickets in "Meus ingressos" (`R09`), and after logout cannot purchase or view "Meus ingressos" (`401`).
- **AC-INT-04 (`F01 → F04`)**: The partner `X-Api-Key` seeded by `F01` authenticates all 3 `F04` Partner API routes via the isolated `onRequest` plugin, while invalid/missing keys return `401 unauthorized` even on malformed payloads and valid web session cookies are rejected (`401`) on `/api/partner/*`.
- **AC-INT-05 (`F02 → F03`)**: Only events published in F02 accept purchases in F03; F03's `updateCapacity`, wired into F02's edit endpoint, rejects a capacity below occupied seats (`pending + confirmed`, `R03`) and accepts an increase; F02's price edits preserve `price_cents` on existing F03 tickets (`R03`); F03's extension of `GET /api/events` shows `availableSeats` for events created in F02 (`R05`).
- **AC-INT-06 (`F02 → F04`)**: Draft events created in `F02` are excluded from `F04`'s `GET /api/partner/events` and return `404 event_not_available` on `POST /api/partner/events/{id}/purchases`; once published in `F02`, they immediately appear in `F04` with exact `priceCents` and `availableSeats` (`R02`, `R05`).
- **AC-INT-07 (`F02 → F05`)**: Cancelling a published `F02` event via `F05` removes it from `F02`'s public storefront (`GET /api/events`) and causes `F02`'s edit and publish endpoints to reject further changes (`409`, `R11`); `F02`'s ownership guard blocks Organizador B from cancelling Organizador A's event (`404`, `R13`). F02's edit and publish handlers reject a `cancelled` event with `409` (`R11`), proven here and in AC-F05-2.
- **AC-INT-08 (`F02 → F06`)**: `F06`'s check-in and dashboard mount on `F02`'s `/organizador/eventos/:id` URL (`R04`) and enforce `F02`'s centralized ownership guard (`404` for Organizador B, `R13`); a ticket code from Organizador B's `E2` submitted on Organizador A's `E1` returns `Ingresso inválido para este evento` (`R10`).
- **AC-INT-09 (`F03 → F04`)**: Purchases through `F04` invoke `F03`'s `reserveSeat` and `payment_jobs`/poller so storefront and Partner API share one seat pool (`R05`, `R06`), a pending `0004` API purchase makes `F03`'s storefront show `Ingressos esgotados` (`R07`) until `0004` declines and releases the seat (`R08`), and 30 simultaneous API purchases on a 5-seat event yield exactly `5 × 202` and `25 × 409` (`R07`).
- **AC-INT-10 (`F03 → F05`)**: Cancelling an event via `F05` transitions `F03`'s `pending` (`0003`) tickets to `cancelled` and `confirmed` (`0001`) tickets to `refunded` within `≤ 10 s` (reflected as `cancelado`/`estornado` in `F03`'s "Meus ingressos"), and when `F03`'s poller processes the late `0003` job after `45 s`, the ticket stays `cancelled` and `payment_jobs.done_at` is set with zero `40P01` deadlocks (`R11`).
- **AC-INT-11 (`F03 → F06`)**: Storefront tickets from `F03` (including `confirmed` `C1` at historical price and `declined` tickets) are reflected accurately in `F06`'s dashboard (`Confirmados`, `Pendentes`, `Vagas disponíveis`, `Receita` excluding declined, `R03`, `R12`) and validated by `F06`'s check-in (`C1` → `Entrada liberada` then `Ingresso já utilizado`, `R10`).
- **AC-INT-12 (`F04 → F06`)**: Tickets purchased via `F04` Partner API (`T2` declined, `T3`/`T4` confirmed at different prices) are counted alongside storefront tickets in `F06`'s dashboard (`R12`, `Receita R$ 350,00`), accepted/rejected according to `R10` in `F06`'s check-in (`C2` → `Ingresso não confirmado`, valid Partner API code → `Entrada liberada`), and checking in a ticket in `F06` flips `checkedIn` to `true` on `F04`'s `GET /api/partner/tickets/{ticketId}`.
- **AC-INT-13 (`F05 → F06`)**: After cancelling an event with confirmed (`T6`/`C6`) and pending (`T5`) tickets via `F05`, `F06`'s check-in responds `Evento cancelado` for `C6` (or replaces the input with `Evento cancelado`, `R10`) and `F06`'s dashboard shows `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00`, and `Estornados 1` (`R05`, `R11`, `R12`).
