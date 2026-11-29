# Technical Specification: F02 — Gestão de Eventos e Vitrine Pública

**Feature ID:** `F02` · **Wave:** `2` · **Complexity:** `medium`  
**Binding ADRs:** [ADR-001](../decisions/ADR-001-concorrencia-reserva-vagas-r07.md), [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Adds the `events` table (final shape, already supporting `cancelled`), organizer event CRUD (create draft, list own, read own, edit, publish) under `/api/organizer/events*`, the public storefront `GET /api/events`, the centralized ownership guard `findOwnedEventOr404` (`R13`), and the web UI: storefront at `/`, organizer area at `/organizador` (own events list + "Novo evento" form), and the per-event management page `/organizador/eventos/:id` (`R04`). Adds continuous E2E step `scripts/e2e/steps/20-events.sh`.

### Why
`F03`–`F06` all build on `events` rows, on the single ownership guard (`F05`, `F06`), on the management URL (`F05`, `F06` mount their controls there) and on the storefront list (`F03` extends it with `availableSeats`). Shipping the final `events` schema here means Waves 3–5 add zero `events` migrations.

### Scope

**Included:**
- Migration `apps/api/migrations/002_events.sql` (full `events` table incl. `cancelled_at`, status/capacity/price `CHECK`s).
- `apps/api/src/domain/events/owned-event.ts`: `findOwnedEvent` (single SQL: `WHERE id = $1 AND organizer_id = $2`) and `findOwnedEventOr404` (Fastify helper replying the shared `404` body).
- `apps/api/src/routes/events.ts` (public `GET /api/events`) and `apps/api/src/routes/organizer-events.ts` (all organizer routes inside one `registerOrganizerScope` child scope).
- Web: `StorefrontPage`, `OrganizerEventsPage`, `EventManagePage`, `lib/money.ts` (BRL → integer cents without floats), wiring in `App.tsx`.
- E2E step `20-events.sh`; `AGENTS.md` map update.

**Excluded (owned by later features):**
- `capacity` edit and `availableSeats` (`F03`: `updateCapacity`, `R03`/`R05`), purchase UI/endpoints (`F03`), cancel endpoint/button (`F05`), check-in and dashboard (`F06`).
- Any write to `tickets` or `UPDATE events SET ... capacity` (ADR-001 boundary; the `F02` handlers never touch `capacity` after `INSERT`).

### Assumptions & Project Conventions
- **Zero new npm dependencies (Ponytail):** Zod (already installed) validates bodies; the web uses the existing History router and `apiRequest`.
- **IDs:** `TEXT PRIMARY KEY`, `evt_<16hex>` via existing `generateId("evt")` (`auth/crypto.ts`), so arbitrary strings in `/:id` never raise `22P02`.
- **Prices:** API only accepts `priceCents` (integer). The UI converts a BRL string (`49,90`, `49.9`, `50`) to cents with a regex + string math, never `parseFloat * 100`.
- **Bounds (trust boundary, avoids PG `22003` → `500`):** `name` 1–120 chars after `trim`, `location` 1–200 after `trim`, `capacity` ≤ `1_000_000`, `priceCents` ≤ `100_000_000`.
- **Dates:** `startsAt` is an ISO-8601 datetime string with offset/`Z` (`z.string().datetime({ offset: true })`); strict `> now()` is checked in Node for create/edit/publish. Stored as `timestamptz`, returned via `toISOString()`.
- **Error body:** reuse F01 shape `{ "error": "<code>", "message": "<pt-BR>" }`. Codes: `invalid_request` (`422`), `event_not_found` (`404`), `event_cancelled` (`409`).
- **Validation order on organizer routes:** `401/403` (scope hook) → `404` (ownership) → `422` (body) → `409` (state). Ownership always precedes everything so a foreign id never reveals more than `404`.
- **`capacity` in `PATCH` body is silently stripped** (Zod default object behavior), not rejected, as long as at least one editable field remains: `{ "capacity": 5 }` alone becomes empty after the strip and returns `422` (never `200` with nothing changed). `patchSchema` and `createSchema` are `export`ed from `organizer-events.ts` with a comment `// F03 adds capacity here (delegates to updateCapacity)` so the `F03` agent extends the schema instead of recreating it (F02 and F03 are sequential, no merge conflict).
- **Cancelled race-safety without locks:** edit/publish are single conditional `UPDATE ... WHERE id = $1 AND organizer_id = $2 AND status <> 'cancelled' RETURNING *`; `0` rows → re-read via guard → `404` or `409`. The future-date rule is repeated in SQL to close the check-then-update window: edit adds `AND $n > now()` when `startsAt` is sent, publish adds `AND starts_at > now()`; on `0` rows the re-read classifies the outcome (`404`, `409` cancelled, `422` stale/past date, or `200` already-published). A concurrent `F05` cancel (which holds the `events` row lock per ADR-001) therefore can never be overwritten by an edit/publish. No `FOR UPDATE` is needed here and no other lock is taken (lock order unaffected).
- **Shortcut:** `published` events whose `startsAt` has passed stay on the storefront (PRD defines the list only by `status`); revisit if a past-events filter is requested.

---

## 2. Architecture Impact

### Affected Components

```mermaid
flowchart TD
  Visitor["Visitor / Participant"] -->|"GET /api/events"| EventsRoute["routes/events.ts"]
  Organizer["Organizer (cookie)"] -->|"/api/organizer/events*"| OrgRoute["routes/organizer-events.ts"]
  OrgRoute --> Scope["registerOrganizerScope (F01)"]
  OrgRoute --> Guard["domain/events/owned-event.ts"]
  Guard -->|"WHERE id=$1 AND organizer_id=$2"| Events[("events")]
  EventsRoute -->|"status = 'published'"| Events
  OrgRoute --> Events
  Events -->|"organizer_id FK"| Users[("users (F01)")]
  Web["apps/web pages"] --> EventsRoute
  Web --> OrgRoute
```

### Boundaries
- Public route file has **no** auth hook; organizer route file mounts only inside `registerOrganizerScope` (cookie only; `X-Api-Key` never accepted).
- Future consumers: `F03` extends `routes/events.ts` list query and the `PATCH` schema; `F05`/`F06` add their own route files and import `findOwnedEvent`/`findOwnedEventOr404`.

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Ownership isolation (`R13`, ADR-003) | One SQL constant `WHERE id = $1 AND organizer_id = $2` in `findOwnedEvent`; foreign and missing ids are indistinguishable (`404 event_not_found`). Every `/:id` organizer handler calls it first | Fetch by id then compare owner (leaks timing/shape, risks `403`) | One extra tiny module; impossible to forget the filter when all handlers share it |
| Route layout (route autoload) | Two files: `events.ts` (public) and `organizer-events.ts` (scoped). Autoload registers both with no shared list edit | One file mixing public and organizer routes | Keeps the auth boundary visible per file; `F03` extends `events.ts` without touching organizer code |
| Edit/publish vs cancel race (`R11`, ADR-001) | Conditional single-statement `UPDATE ... AND status <> 'cancelled' RETURNING *` | `SELECT ... FOR UPDATE` transaction in `F02` | No transaction and no lock-order surface; F05's cancel still serializes on the row lock |
| Publish idempotency | `UPDATE ... SET status='published' WHERE ... AND status = 'draft' AND starts_at > now()`; `0` rows → re-read: `published` → `200` unchanged, `cancelled` → `409`, draft with past `starts_at` → `422` | `409` on already-published | Safer on double-click/retry; no extra state |
| Money input (`R01`) | `lib/money.ts` `parseBrlToCents(str): number \| null` with `/^\d{1,7}([.,]\d{1,2})?$/`, integer math on the split parts | `Math.round(parseFloat(v) * 100)` | Avoids `19.99 * 100 = 1998.9999…`; ~8 lines |
| Event list ordering | Storefront `ORDER BY starts_at ASC, id`; organizer list `ORDER BY created_at DESC, id` | Unordered | Deterministic output for tests and the evaluator |
| Public payload | Storefront returns only `id, name, startsAt, location, priceCents` (no `capacity`, `organizerId`, `status`) | Return full row | Minimal exposure; `F03` appends `availableSeats` |
| Management page slots | `EventManagePage` renders edit form + publish control; `F05`/`F06` add their sections as additional components in the same page file region | Pre-built empty slot components | No speculative code; documented merge point |

---

## 4. Component Overview

### Backend (`apps/api/`)

| File | Responsibility |
|---|---|
| `migrations/002_events.sql` | Creates `events` + indexes (see §6) |
| `src/domain/events/owned-event.ts` | `EventRow` type, `toEventJson(row)`, `EVENT_NOT_FOUND` body, `findOwnedEvent(db, eventId, organizerId)` → `EventRow \| null`, `findOwnedEventOr404(request, reply)` (reads `request.params.id` + `request.user.id`, sends `404` and returns `null` when missing) |
| `src/routes/events.ts` | `GET /api/events` public list (published only) |
| `src/routes/organizer-events.ts` | `POST/GET /api/organizer/events`, `GET/PATCH /api/organizer/events/:id`, `POST /api/organizer/events/:id/publish`; Zod schemas (`createSchema`, `patchSchema`) |
| `src/routes/organizer-events.test.ts` | Integration tests for organizer routes (see §7) |
| `src/routes/events.test.ts` | Storefront integration tests |
| `src/domain/events/owned-event.test.ts` | Guard unit/integration tests + schema constraint tests |

### Frontend (`apps/web/`)

| File | Responsibility |
|---|---|
| `src/pages/StorefrontPage.tsx` | `/`: fetches `GET /api/events`, renders name, pt-BR date/time, location, price `R$ 49,90`; empty state "Nenhum evento disponível." |
| `src/pages/OrganizerEventsPage.tsx` | `/organizador`: own events list (name, status label `Rascunho`/`Publicado`/`Cancelado`, link to management URL) + "Novo evento" form (name, `datetime-local`, location, capacity, price BRL) with inline messages: invalid price (`abc`, `0`) and empty/malformed date are blocked client-side with a visible message and **no API call**; capacity `0` and past date go to the server and show its `422` `message` |
| `src/pages/EventManagePage.tsx` | `/organizador/eventos/:id`: loads `GET /api/organizer/events/:id`; on `404` renders only "Evento não encontrado"; else edit form (name, start, location, price — **no capacity field**), "Salvar" and "Publicar" (hidden when not `draft`); after `Publicar`/`Salvar` the page state is replaced with the returned event JSON so the label switches to `Publicado` without reload; edit/publish disabled when `cancelled` |
| `src/lib/money.ts` + `money.test.ts` | `parseBrlToCents`, `formatBrl(cents)` (`Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })`) |
| `src/lib/datetime.ts` + `datetime.test.ts` | `localInputToIso(value)`: accepts `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss` (what `datetime-local` yields, including typed values in headless browsers), returns `new Date(value).toISOString()` (offset `Z`, so the server's `datetime({ offset: true })` accepts it) or `null` when empty/malformed/invalid; `isoToLocalInput(iso)` formats an ISO instant back to `YYYY-MM-DDTHH:mm` in local time for the edit form |
| `src/App.tsx` | Route `/` → storefront, `/organizador` and `/organizador/eventos/:id` → pages, both inside `OrganizerGuard` (F01) |
| `src/api.ts` | Typed helpers `listEvents`, `listOrganizerEvents`, `createEvent`, `getOrganizerEvent`, `patchEvent`, `publishEvent` using existing `apiRequest` |

### Harness & Docs
- `scripts/e2e/steps/20-events.sh` (reserved prefix `20-`; logs in itself via `curl` cookie jars; follows `10-auth.sh` helpers/`expect_status` style).
- `vitest.config.ts`: add `apps/web/src/**/*.test.ts` to `include` (for `money.test.ts` and `datetime.test.ts`). Environment stays `node`: both helpers are pure (no DOM), so no `jsdom`/`happy-dom` dependency is added; any future DOM test would be a new dependency and needs explicit approval.
- ADR-001 guard: `routes/organizer-events.ts` contains `UPDATE events SET name = ..., price_cents = ...` (never `capacity =`), which `check-guards.mjs` must not flag; this is already covered by the existing test `allows UPDATE events modifying non-capacity fields (F02 PATCH)` in `scripts/check-guards.test.ts`, so no guard change is required.
- `docs/prd_progress.json`: handled by the `/implement` flow (`implementing` at start, `implemented` at end); only the independent evaluator sets `done`. Plan step 10 does not edit it manually.
- `AGENTS.md`: artifact map line for the events module.

---

## 5. API Contracts

All organizer routes sit behind `registerOrganizerScope` (`401` visitor / `403` participant / `401` for `X-Api-Key` only). Event JSON (`toEventJson`):

```json
{
  "id": "evt_9f3a1c0b7d2e4a55",
  "name": "Show do Bar do Zé",
  "startsAt": "2027-03-10T22:00:00.000Z",
  "location": "Bar do Zé, Rua A, 100",
  "capacity": 50,
  "priceCents": 4990,
  "status": "draft",
  "cancelledAt": null,
  "createdAt": "2026-11-28T20:00:00.000Z",
  "updatedAt": "2026-11-28T20:00:00.000Z"
}
```

### `POST /api/organizer/events` (`R01`, `R02`)
Request:
```json
{ "name": "Show do Bar do Zé", "startsAt": "2027-03-10T22:00:00.000Z", "location": "Bar do Zé, Rua A, 100", "capacity": 50, "priceCents": 4990 }
```
- `201` → event JSON above, `status: "draft"`, `organizer_id = session user`. Client-supplied `status`/`organizerId`/`id` ignored.
- `422 { "error": "invalid_request", "message": "<first Zod issue in pt-BR>" }` for: missing/blank `name` or `location`, `startsAt` not ISO or `<= now`, `capacity` not integer or `< 1` or `> 1_000_000`, `priceCents` not integer or `<= 0` or `> 100_000_000`, non-object/malformed JSON body. Nothing inserted.

### `GET /api/organizer/events`
- `200 { "events": [ <event JSON>, ... ] }` only rows with `organizer_id = session user`, `created_at DESC, id`.

### `GET /api/organizer/events/:id` (`R04`, `R13`)
- `200 <event JSON>` for owned event.
- `404 { "error": "event_not_found", "message": "Evento não encontrado." }` for foreign **or** nonexistent id (identical bytes; no event field).

### `PATCH /api/organizer/events/:id` (`R01`, `R03`, `R11`)
Request (any subset, ≥ 1 field of `name`, `startsAt`, `location`, `priceCents`; other keys incl. `capacity` stripped):
```json
{ "priceCents": 5990 }
```
- `200 <event JSON>` with persisted values, `updated_at = now()`.
- `404` ownership (as above) → `422 invalid_request` (empty after strip — e.g. `{}` or only `{ "capacity": 5 }` —, blank `name`/`location`, `startsAt <= now`, `priceCents <= 0` or non-integer) → `409 { "error": "event_cancelled", "message": "Evento cancelado não pode ser alterado." }` when `status = 'cancelled'`.
- Price change affects only `events.price_cents` (current price); existing tickets keep their own snapshot (`F03`).

### `POST /api/organizer/events/:id/publish` (`R02`, `R11`)
- `200 <event JSON>`: `draft → published`; already `published` → `200` unchanged.
- `404` ownership; `422 invalid_request` if `starts_at <= now()` (draft stale); `409 event_cancelled` if `cancelled`.

### `GET /api/events` (public, `R02`)
- No auth required; any cookie/key ignored.
- `200 { "events": [ { "id": "evt_...", "name": "...", "startsAt": "2027-03-10T22:00:00.000Z", "location": "...", "priceCents": 4990 } ] }` — only `status = 'published'`, `ORDER BY starts_at ASC, id`.

### Plugin/Helper Contract: `findOwnedEvent` / `findOwnedEventOr404` (`F05`, `F06`)
```ts
findOwnedEvent(db: { query: Pool["query"] }, eventId: string, organizerId: string): Promise<EventRow | null>
findOwnedEventOr404(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply): Promise<EventRow | null> // sends 404 EVENT_NOT_FOUND when null
```
`F05`/`F06` transactional code that needs `FOR UPDATE` keeps the same `WHERE id = $1 AND organizer_id = $2` predicate on the transaction `client` and must reply with the exported `EVENT_NOT_FOUND` body.

---

## 6. Data Model

### Table: `events`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | `evt_<16hex>` |
| `organizer_id` | `text` | No | - | FK `users(id)` |
| `name` | `text` | No | - | 1–120 chars (app-validated) |
| `starts_at` | `timestamptz` | No | - | Start instant |
| `location` | `text` | No | - | 1–200 chars (app-validated) |
| `capacity` | `integer` | No | - | `>= 1` |
| `price_cents` | `integer` | No | - | `> 0`, current price |
| `status` | `text` | No | `'draft'` | `draft \| published \| cancelled` |
| `cancelled_at` | `timestamptz` | Yes | - | Set by `F05` |
| `created_at` | `timestamptz` | No | `now()` | |
| `updated_at` | `timestamptz` | No | `now()` | |

**Indexes:**

| Index Name | Columns | Type | Purpose |
|---|---|---|---|
| `idx_events_organizer` | `organizer_id, created_at DESC` | btree | Organizer list |
| `idx_events_status_starts_at` | `status, starts_at` | btree | Storefront / Partner list |

**Constraints:**

| Constraint | Type | Definition | Purpose |
|---|---|---|---|
| `events_pkey` | PRIMARY KEY | `id` | Identity |
| `events_organizer_fk` | FOREIGN KEY | `organizer_id REFERENCES users(id)` | Integrity |
| `events_status_chk` | CHECK | `status IN ('draft','published','cancelled')` | Final status set (no Wave 4 migration) |
| `events_capacity_chk` | CHECK | `capacity >= 1` | `R01` safety net |
| `events_price_chk` | CHECK | `price_cents > 0` | `R01` safety net |

**Migration `apps/api/migrations/002_events.sql`:**
```sql
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  location TEXT NOT NULL,
  capacity INTEGER NOT NULL CONSTRAINT events_capacity_chk CHECK (capacity >= 1),
  price_cents INTEGER NOT NULL CONSTRAINT events_price_chk CHECK (price_cents > 0),
  status TEXT NOT NULL DEFAULT 'draft' CONSTRAINT events_status_chk CHECK (status IN ('draft', 'published', 'cancelled')),
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_events_organizer ON events (organizer_id, created_at DESC);
CREATE INDEX idx_events_status_starts_at ON events (status, starts_at);
```

---

## 7. Testing Strategy

Tests run through `./scripts/gates.sh` against isolated `catraca_test`; each test builds the app via `buildApp({ pool })`, seeds with `runSeed(pool)` and logs in via `POST /api/auth/login` to obtain `catraca_session`. Future dates are computed relative to `Date.now()`.

| Test File | Test Type | Target |
|---|---|---|
| `apps/api/src/domain/events/owned-event.test.ts` | Integration | Guard + schema |
| `apps/api/src/routes/organizer-events.test.ts` | Integration (`app.inject`) | Organizer routes, `R01`/`R02`/`R03`/`R13` |
| `apps/api/src/routes/events.test.ts` | Integration | Storefront |
| `apps/web/src/lib/money.test.ts` | Unit | BRL parsing/format |
| `apps/web/src/lib/datetime.test.ts` | Unit | `datetime-local` → ISO conversion |
| `scripts/e2e/steps/20-events.sh` | E2E (live default mode) | Full API flow incl. isolation |

### `owned-event.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `returns owned event` | Organizer A event looked up by A | row returned |
| `returns null for foreign and missing ids identically` | B looks up A's id; random id | both `null` |
| `schema rejects invalid rows` | Direct `INSERT` with status `bogus`, capacity `0`, price `0` | each fails with `23514` |
| `schema accepts cancelled status` | Insert `cancelled` + `cancelled_at` | succeeds |

### `organizer-events.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `creates draft event owned by session organizer` | Valid body + hostile `status`/`organizerId` | `201`, `status = draft`, owner = A |
| `rejects invalid create payloads` | Table-driven: past date, bad ISO, capacity `0/-1/1.5/"5"/1e7`, price `0/-1/1.5`, blank name/location, malformed JSON | each `422`, `COUNT(events)` unchanged |
| `lists only own events` | A and B create events | each list contains only own |
| `get returns own event, 404 for foreign and unknown identically` | B and unknown id vs A's event | same status and body bytes, no event fields |
| `publish draft makes event public` | Publish then `GET /api/events` unauthenticated | present with exact fields |
| `publish is idempotent` | Publish twice | both `200` |
| `publish rejects stale draft` | `UPDATE events SET starts_at` into past via SQL then publish | `422`, still `draft` (SQL `starts_at > now()` condition, not only Node check) |
| `edit updates name/startsAt/location/price and strips capacity` | PATCH with all fields + `capacity: 999` | persisted; `capacity` unchanged |
| `edit rejects invalid payloads` | Past date, price `0`, blank name, `{}`, `{ capacity: 5 }` | `422`, row unchanged |
| `cancelled event is rejected by edit and publish` | Set `status='cancelled'` via SQL | both `409 event_cancelled`, row unchanged |
| `foreign organizer cannot patch or publish` | B PATCH/publish A's id | `404`, row unchanged |
| `rbac on all organizer event routes` | visitor, participant, partner key, valid session | `401`, `403`, `401`, `2xx` |
| `edit/publish never overwrites a concurrent cancel` | Fire `UPDATE ... status='cancelled'` and PATCH/publish in `Promise.all` x20 | final status is `cancelled` whenever cancel ran; no `500` |

### `events.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `lists only published events ordered by startsAt` | draft, published (2), cancelled | only published, ascending, exact keys |
| `ignores cookies and api keys` | with/without cookie | identical response |
| `empty list` | none published | `200 { events: [] }` |

### `datetime.test.ts`
| Test Function | Description | Assertions |
|---------------|-------------|------------|
| `converts datetime-local values to ISO with Z` | `"2027-03-10T22:00"`, `"2027-03-10T22:00:30"` | equals `new Date(value).toISOString()`, ends with `Z`, passes `z.string().datetime({ offset: true })` |
| `rejects empty or malformed values` | `""`, `"amanhã"`, `"2027-13-40T99:99"`, `"2027-03-10"` | `null` |
| `round-trips for the edit form` | `isoToLocalInput(localInputToIso(v))` | equals `v` |

### `money.test.ts`
| Test Function | Description | Assertions |
|---|---|---|
| `parses valid BRL strings` | `"49,90"`, `"49.9"`, `"50"`, `"0,01"`, `"19.99"` | `4990`, `4990`, `5000`, `1`, `1999` |
| `rejects invalid strings` | `""`, `"abc"`, `"1,234"`, `"-5"`, `"0"` , `"0,00"` | `null` |
| `formats cents` | `4990` | `"R$ 49,90"` (normalized NBSP) |
