# Technical Specification: F01 — Autenticação, Sessões, Seed e Controle de Acesso

**Feature ID:** `F01` · **Wave:** `1` (Foundation) · **Complexity:** `medium`  
**Binding ADRs:** [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Implements Catraca's authentication, session persistence, idempotent demo seed, role-based access control (`R13`) via a reusable organizer plugin scope, isolated Partner `X-Api-Key` authentication plugin, minimal web authentication UI (Entrar, Criar conta, Sair, role-aware navigation, loading-safe organizer route guard, global `401` session reset), and continuous E2E step `scripts/e2e/steps/10-auth.sh`.

### Why
All domain features (`F02`–`F06`) depend on authenticated sessions (`participant` vs `organizer`), pre-seeded demo accounts and partner key, structural organizer-route protection (`R13`), and strict authentication boundary isolation (`ADR-003`) so that cookie auth and `X-Api-Key` auth never cross-inherit and malformed payloads on `/api/partner/*` obey the exact `401 → 422` precedence.

### Scope

**Included:**
- Versioned SQL migration `apps/api/migrations/001_auth_and_partner_keys.sql` creating `users` (with `UNIQUE` index on `lower(email)`), `sessions` (`token_hash` primary key, `expires_at`), and `partner_api_keys` (`key_hash`, `label`, `active`).
- Password hashing helper (`crypto.scrypt` async, `N=16384`, per-user random salt, single-field `scrypt$16384$salt$hash`, constant-time `crypto.timingSafeEqual`, plus constant-time dummy verification for unknown emails) and opaque session token generator (32 random bytes, SHA-256 hex digest persisted).
- Idempotent seed in `apps/api/src/db/seed.ts` creating Organizador A (`orga@demo.catraca`), Organizador B (`orgb@demo.catraca`), Participante Demo (`participante@demo.catraca`), all with demo password `catraca123`, and active partner key `demo-catraca-partner-key` (stored as SHA-256 hash). Checks user existence before invoking `scrypt` (avoiding redundant hashing on repeat runs) while retaining `INSERT ... ON CONFLICT DO NOTHING` for concurrency safety.
- Two strictly isolated Fastify auth plugins with zero cross-inheritance (`Provides` for `F02`, `F03`, `F04`, `F05`, `F06`):
  1. `apps/api/src/plugins/session-auth.ts` — cookie session resolution (`catraca_session`, `HttpOnly; SameSite=Lax; Path=/`, no `Secure` flag), route hooks (`requireAuth`, `requireParticipant`, `requireOrganizer`), and **`registerOrganizerScope(app)`** (attaching `requireOrganizer` in `onRequest` across an entire encapsulated plugin scope so `F02`, `F05`, and `F06` enforce `R13` by construction on all `/api/organizer/*` routes).
  2. `apps/api/src/plugins/partner-auth.ts` — `registerPartnerAuth(app)` attaching an `onRequest` `X-Api-Key` validator (before body parsing, returning `401 {"error":"unauthorized"}`) and a scoped `setErrorHandler` converting **only** Fastify parser errors (`FST_ERR_CTP_*` and `SyntaxError`) into `422 {"error":"invalid_request"}`.
- Autoloaded HTTP endpoints in `apps/api/src/routes/auth.ts`:
  - `POST /api/auth/register`: trims and lowercases `email`, ignores any client-supplied `role` field (always persists `role = 'participant'`), inserts `users` and `sessions` atomically inside a single PostgreSQL transaction (using `client`), and maps unique-violation error `23505` directly to `409 {"error":"email_already_registered","message":"Este e-mail já está cadastrado."}` with no prior `SELECT`.
  - `POST /api/auth/login`, `POST /api/auth/logout` (idempotent with or without cookie), `GET /api/auth/me`, plus scoped `setErrorHandler` converting parser/content-type errors (`FST_ERR_CTP_*`, `SyntaxError`) on `/api/auth/*` into `422` (never `500`).
  - `GET /api/organizer/me` registered inside a child scope using `registerOrganizerScope(app)`.
- Minimal React 19 SPA navigation, History API client routing (`/` Vitrine placeholder, `/entrar`, `/cadastro`, `/meus-ingressos` placeholder, `/organizador` + `/organizador/*` guarded shell), login/signup/logout flows, `loading`-safe `OrganizerGuard` (renders empty `null` while session loads so zero organizer content ever flashes), and global `401` handler in `apps/web/src/api.ts` clearing client session state on any unauthorized response.
- E2E step `scripts/e2e/steps/10-auth.sh` using `set -euo pipefail` and an `expect_status` assertion helper to fail visibly (`exit != 0`) on any regression.
- Update `AGENTS.md` demo seed credentials section with the demo password (`catraca123`).

**Excluded:**
- Event tables, organizer event CRUD/publish, centralized event ownership guard `findOwnedEventOr404`, and storefront event listing (`F02`).
- Ticket purchase, simulated payment gateway, concurrency locking, and "Meus ingressos" ticket list (`F03`).
- Partner API business routes (`/api/partner/events`, `/api/partner/events/{id}/purchases`, `/api/partner/tickets/{id}`) (`F04`, which consumes `partner-auth.ts` from `F01`).
- Event cancellation (`F05`), check-in, and organizer dashboard (`F06`).
- Organizer self-registration (out of scope per PRD §7).

### Assumptions & Project Conventions
- **Zero new npm dependencies (Ponytail):** Uses Node.js built-in `node:crypto` (`scrypt`, `randomBytes`, `createHash`, `timingSafeEqual`), native ~20-line HTTP `Cookie` / `Set-Cookie` parsing & serialization (no `@fastify/cookie`), Fastify 5 native child-scope plugin encapsulation (no `fastify-plugin`), and a minimal History API SPA router in `apps/web` (no `react-router-dom`).
- **Fixed `scrypt` cost (`N = 16384`, Ponytail):** No test-only `SCRYPT_N` environment override is added. Because `seed.ts` skips hashing already-existing users and purchase/API flows validate SHA-256 session/API-key hashes rather than `scrypt`, keeping `N = 16384` constant adds `< 1 s` across all tests while keeping test and default-mode hash contracts identical and requiring zero changes to F00's ADR-002 guard.
- **Entity ID convention (`TEXT PRIMARY KEY`):** All entity IDs across Catraca (`users.id`, `partner_api_keys.id`, and downstream `events.id`/`tickets.id`) use `TEXT` strings (`usr_<16hex>` for newly created users; deterministic `usr_orga`, `usr_orgb`, `usr_participant`, `key_demo_partner` for seeded records) so arbitrary string IDs in URL paths never raise PostgreSQL `22P02` UUID syntax errors.
- **Demo seed password:** `catraca123` for `orga@demo.catraca`, `orgb@demo.catraca`, and `participante@demo.catraca`; partner API key `demo-catraca-partner-key`. Clearly demo-only, documented in `AGENTS.md` (and `README.md` at final delivery).
- **Session TTL:** 7 days (`604800` seconds). Expired-session verification inserts an expired row directly into `sessions` in PostgreSQL rather than overriding server startup config.
- **Registration session behavior:** `POST /api/auth/register` creates the participant (`role = 'participant'`), opens a session in the same transaction, and sets the `catraca_session` cookie so the UI flow lands logged in on `/` without requiring a redundant login step; `POST /api/auth/login` also authenticates the account independently.
- **Reuse of `F00` conventions:** Migrations live in `apps/api/migrations/NNN_<name>.sql`, routes live in `apps/api/src/routes/*.ts` exporting `export default async function (app: FastifyInstance)`, tests run against isolated `catraca_test` via `./scripts/gates.sh`, and F01 E2E step uses reserved prefix `10-`.

---

## 2. Architecture Impact

### Affected Components
- **Database Migration (`apps/api/migrations/`):** `001_auth_and_partner_keys.sql`
- **Backend Auth & Seed (`apps/api/src/`):** `auth/crypto.ts`, `auth/cookies.ts`, `plugins/session-auth.ts`, `plugins/partner-auth.ts`, `routes/auth.ts`, `db/seed.ts`
- **Frontend SPA (`apps/web/src/`):** `api.ts`, `router.ts`, `App.tsx`, `pages/LoginPage.tsx`, `pages/RegisterPage.tsx`, `pages/OrganizerGuard.tsx`
- **Harness & Docs:** `scripts/e2e/steps/10-auth.sh`, `AGENTS.md`

### Component & Auth Boundary Flow

```mermaid
graph TD
    WEB["apps/web (SPA: /, /entrar, /cadastro, /organizador/*)"] --> API["Fastify Single Port ($WEB == $API)"]
    PARTNER["Partner Client (X-Api-Key)"] --> API

    API --> AUTH_SCOPE["Web Auth Scope (routes/auth.ts)"]
    API --> ORG_SCOPE["Organizer Scope (registerOrganizerScope: F01 /me, F02/F05/F06)"]
    API --> PART_SCOPE["Partner Scope (registerPartnerAuth: F04 routes/partner.ts)"]

    AUTH_SCOPE --> SESS_PLG["plugins/session-auth.ts (Cookie catraca_session)"]
    ORG_SCOPE --> SESS_PLG
    SESS_PLG --> CRYPTO["auth/crypto.ts (scrypt + SHA-256 + timingSafeEqual)"]
    SESS_PLG --> DB_SESS["PostgreSQL: users + sessions"]

    PART_SCOPE --> PART_PLG["plugins/partner-auth.ts (onRequest X-Api-Key + Parser 422 Handler)"]
    PART_PLG --> CRYPTO
    PART_PLG --> DB_KEY["PostgreSQL: partner_api_keys"]

    SEED["db/seed.ts (exists check + ON CONFLICT DO NOTHING)"] --> DB_SESS
    SEED --> DB_KEY
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Password hashing & seed performance (`ADR-003`, Ponytail) | Async `crypto.scrypt` (`N=16384, r=8, p=1`, 16-byte random salt, 64-byte key) stored as `scrypt$16384$<saltHex>$<hashHex>`, verified via `crypto.timingSafeEqual` (with dummy hash on unknown email). `seed.ts` checks if each seeded user already exists before computing `scrypt`, still using `ON CONFLICT DO NOTHING` on `INSERT`. Keep `N=16384` fixed (no `SCRYPT_N` env override) | Always hashing in seed or adding test-only `SCRYPT_N` env var (requiring ADR-002 guard expansion) | Repeat `up.sh` runs do zero redundant scrypt work, tests verify the exact production `scrypt$16384$...` format, and total scrypt test time stays `< 1 s` |
| Race-free duplicate registration & atomic user+session creation | Normalize email with `trim().toLowerCase()`, run `INSERT INTO users` + `INSERT INTO sessions` in a single `BEGIN ... COMMIT` transaction (using `client` only) with no prior `SELECT`, and map PostgreSQL `23505` directly to `409 {"error":"email_already_registered","message":"Este e-mail já está cadastrado."}` | Pre-check `SELECT` before `INSERT` or separate non-transactional inserts | Eliminates TOCTOU `500` errors under concurrent signups for the same email and prevents orphan users without a session on partial failure |
| Reusable `registerOrganizerScope(app)` (`R13`, `ADR-003`) | Export `registerOrganizerScope(app)` from `plugins/session-auth.ts`, attaching an `onRequest` hook running `requireOrganizer` across the entire encapsulated child scope; consumed by `GET /api/organizer/me` in `F01` and all `/api/organizer/*` route plugins in `F02`, `F05`, `F06` | Manually adding `preHandler: [requireOrganizer]` to every individual organizer route | Enforces `401` (visitor / `X-Api-Key`) and `403` (participant) structurally by construction across all organizer routes so a future route cannot forget the guard |
| Narrow parser-only `setErrorHandler` in `partner-auth.ts` (`ADR-003`) | `registerPartnerAuth(app)` validates `X-Api-Key` in `onRequest` (before body parsing) and converts **only** Fastify content-type/JSON parser errors (`error.code?.startsWith("FST_ERR_CTP_")` or `error instanceof SyntaxError`) to `422 {"error":"invalid_request"}` — never matching generic `statusCode === 400` | Mapping any `statusCode === 400` error to `422` | Prevents masking non-parser `400` errors while still mapping malformed JSON (`SyntaxError`), empty JSON (`FST_ERR_CTP_EMPTY_JSON_BODY`), and wrong media types like `text/plain` (`FST_ERR_CTP_INVALID_MEDIA_TYPE`) to `422 invalid_request` after `401` key check |
| Cookie handling & SPA routing (Ponytail) | ~20-line pure-TS cookie parser/builder (`auth/cookies.ts`, `HttpOnly; SameSite=Lax; Path=/`, no `Secure`) and ~25-line History API SPA router (`apps/web/src/router.ts`) | Adding `@fastify/cookie`, `fastify-plugin`, and `react-router-dom` | Zero new dependencies, zero React 19 peer conflicts, full control over exact cookie flags and SPA deep-link routing |
| Loading-safe frontend guard & global `401` reset (`R13`) | Auth state tracks `"loading" \| "authenticated" \| "anonymous"`. `OrganizerGuard` renders `null` while `"loading"`, redirects `"anonymous"` to `/entrar`, and renders access-denied (zero organizer data) for `"participant"`. `api.ts` clears client session state whenever any non-login API call returns `401` | Optimistically rendering organizer layout while `/api/auth/me` is in flight | Guarantees zero flash of organizer UI or event metadata to unauthorized users and avoids stale UI after logout/expiration |
| Entity ID column type | `TEXT PRIMARY KEY` (`usr_<16hex>` for new users; deterministic `usr_orga`/`usr_orgb`/`usr_participant`/`key_demo_partner` for seed) | PostgreSQL `UUID` columns | Matches brief's free-form string IDs and prevents `22P02` DB errors when arbitrary non-UUID strings are passed in URL parameters |

---

## 4. Component Overview

### Backend (`apps/api/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/src/auth/crypto.ts` | New | Password & token cryptography | `hashPassword`, `verifyPassword` (`scrypt$16384$salt$hash` + `timingSafeEqual` + precomputed dummy hash for unknown email), `generateSessionToken` (32 random bytes hex), `sha256Hex`, `generateId(prefix)` |
| `apps/api/src/auth/cookies.ts` | New | Session cookie helpers | `SESSION_COOKIE_NAME` (`catraca_session`), `SESSION_TTL_SECONDS` (`604800`), `parseCookie` (safe against malformed cookie headers), `buildSessionCookieHeader` (`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`, no `Secure`), `buildClearSessionCookieHeader` (`Max-Age=0`) |
| `apps/api/src/plugins/session-auth.ts` | New | Isolated cookie-session auth plugin (`ADR-003`, `R13`) | Exports `SessionUser`, `resolveSessionUser`, `requireAuth`, `requireParticipant`, `requireOrganizer`, and **`registerOrganizerScope(app)`** (`onRequest` enforcing `requireOrganizer` across an entire child plugin scope); rejects expired/malformed cookies with `401` + clear cookie; never reads `X-Api-Key` |
| `apps/api/src/plugins/partner-auth.ts` | New | Isolated `X-Api-Key` auth plugin (`ADR-003`) | Exports `registerPartnerAuth(app)`: attaches `onRequest` hook validating `X-Api-Key` SHA-256 hash against active `partner_api_keys` (returning `401 {"error":"unauthorized"}` before body parsing, ignoring cookies) and scoped `setErrorHandler` converting **only** parser errors (`FST_ERR_CTP_*` or `SyntaxError`) to `422 {"error":"invalid_request"}` |
| `apps/api/src/routes/auth.ts` | New | Auth & organizer-session HTTP routes | Autoloaded default-export plugin registering `POST /api/auth/register` (atomic tx, ignores client `role`, maps `23505` → `409`), `POST /api/auth/login`, `POST /api/auth/logout` (idempotent), `GET /api/auth/me`, scoped parser error handler (`422`), and child scope with `registerOrganizerScope` exposing `GET /api/organizer/me` |
| `apps/api/src/db/seed.ts` | Modified | Idempotent demo seed | Checks existence before hashing passwords (`catraca123`), then inserts `Organizador A`, `Organizador B`, `Participante Demo`, and hashed `demo-catraca-partner-key` using `INSERT ... ON CONFLICT DO NOTHING` |

### Frontend (`apps/web/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/web/src/api.ts` | New | Typed fetch client | Wraps `/api/auth/*` and `/api/organizer/me` with `credentials: "same-origin"`, structured error extraction, and global `401` callback clearing client session state on non-login endpoints |
| `apps/web/src/router.ts` | New | Minimal SPA router | Exposes `usePathname()` and `navigate(path)` over History API (`pushState`/`popstate`) |
| `apps/web/src/pages/LoginPage.tsx` | New | Login screen (`/entrar`) | Accessible form (email, password), submits `POST /api/auth/login`, shows generic invalid credentials error, redirects organizer → `/organizador` and participant → `/` |
| `apps/web/src/pages/RegisterPage.tsx` | New | Participant signup screen (`/cadastro`) | Accessible form (name, email, password), submits `POST /api/auth/register`, shows `409` duplicate email (`Este e-mail já está cadastrado.`) or `422` validation message, redirects to `/` on success |
| `apps/web/src/pages/OrganizerGuard.tsx` | New | Loading-safe organizer UI boundary (`/organizador`, `/organizador/*`) | Renders empty `null` while auth state is `"loading"` (zero flash of organizer UI); redirects `"anonymous"` to `/entrar`; displays access-denied message (zero organizer data) for `"participant"`; renders children only for confirmed `"organizer"` |
| `apps/web/src/App.tsx` | Modified | App shell & navigation | Loads current session via `GET /api/auth/me` (`loading` → `authenticated` \| `anonymous`), registers `401` reset handler, renders role-appropriate navigation ("Vitrine", "Entrar"/"Criar conta" for visitor, "Meus ingressos"/"Sair" for participant, "Área do organizador"/"Sair" for organizer), routes views |

### Harness & Docs

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `scripts/e2e/steps/10-auth.sh` | New | F01 E2E regression step | Uses `set -euo pipefail` + `expect_status` helper; tests seeded logins, participant registration + case-variant `409` duplicate + ignored `role` escalation, `GET /api/auth/me`, logout session invalidation (and idempotent cookie-less logout), and `/api/organizer/me` RBAC (`401`/`403`/`200` + `X-Api-Key` rejection) against `$BASE_URL` |
| `AGENTS.md` | Modified | Demo credentials doc | Documents the exact demo password `catraca123` alongside the seeded emails and partner key |

### Database

| Migration File | Tables Affected | Operation | Notes |
|---|---|---|---|
| `apps/api/migrations/001_auth_and_partner_keys.sql` | `users`, `sessions`, `partner_api_keys` | CREATE | Creates all F01 auth tables, `lower(email)` unique index, role check constraint, and indexes |

---

## 5. API & Plugin Contracts

### Endpoint: Register Participant
- **Method:** `POST`
- **Path:** `/api/auth/register`
- **Authentication:** None (public; ignores any client-supplied `role` field and always persists `role = "participant"`)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `name` | `string` | Yes | trimmed, `min(1)`, `max(120)` | Participant full name |
| `email` | `string` | Yes | trimmed, lowercased, valid email format | Unique account email (enforced via `idx_users_email_lower`) |
| `password` | `string` | Yes | `min(6)`, `max(128)` | Plaintext password (hashed with `scrypt`, never stored raw) |

*(Any extra field such as `role: "organizer"` is stripped/ignored by Zod and never trusted.)*

**Request Example:**
```json
{
  "name": "Ana Silva",
  "email": "  Ana@Example.com  ",
  "password": "senha123"
}
```

**Response (Success - 201):**
Inserts `users` and `sessions` inside one PostgreSQL transaction (`BEGIN ... COMMIT` via `client`) and sets `Set-Cookie: catraca_session=<64-hex-token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`.

| Field | Type | Description |
|---|---|---|
| `user.id` | `string` | Generated user ID (`usr_<hex>`) |
| `user.name` | `string` | Trimmed display name |
| `user.email` | `string` | Trimmed and lowercased email |
| `user.role` | `string` | Always `"participant"` |

**Response Example (201):**
```json
{
  "user": {
    "id": "usr_4a9f1c2e8b0d3f7a",
    "name": "Ana Silva",
    "email": "ana@example.com",
    "role": "participant"
  }
}
```

**Error Codes:**

| Error Body | HTTP Status | Description |
|---|---|---|
| `{"error":"invalid_request","message":"Dados de cadastro inválidos."}` | `422` | Missing/invalid name, email, password `< 6` chars, malformed JSON, or invalid `Content-Type` |
| `{"error":"email_already_registered","message":"Este e-mail já está cadastrado."}` | `409` | PostgreSQL `23505` unique violation on `lower(email)` (including under concurrent requests) |

---

### Endpoint: Login
- **Method:** `POST`
- **Path:** `/api/auth/login`
- **Authentication:** None (public)

**Request:**

| Field | Type | Required | Validation | Description |
|---|---|---|---|---|
| `email` | `string` | Yes | trimmed, lowercased, valid email | Account email |
| `password` | `string` | Yes | `min(1)` | Account password |

**Request Example:**
```json
{
  "email": "orga@demo.catraca",
  "password": "catraca123"
}
```

**Response (Success - 200):**
Sets header `Set-Cookie: catraca_session=<64-hex-token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`.

**Response Example (200):**
```json
{
  "user": {
    "id": "usr_orga",
    "name": "Organizador A",
    "email": "orga@demo.catraca",
    "role": "organizer"
  }
}
```

**Error Codes:**

| Error Body | HTTP Status | Description |
|---|---|---|
| `{"error":"invalid_request","message":"Informe e-mail e senha válidos."}` | `422` | Missing/malformed fields, malformed JSON, or invalid `Content-Type` (e.g., `text/plain`, `application/xml`) |
| `{"error":"invalid_credentials","message":"E-mail ou senha inválidos."}` | `401` | Unknown email or wrong password (constant-time check; no `Set-Cookie`) |

---

### Endpoint: Current Authenticated User
- **Method:** `GET`
- **Path:** `/api/auth/me`
- **Authentication:** Cookie (`catraca_session`)

**Response (Success - 200):**
```json
{
  "user": {
    "id": "usr_participant",
    "name": "Participante Demo",
    "email": "participante@demo.catraca",
    "role": "participant"
  }
}
```

**Error Codes:**

| Error Body | HTTP Status | Description |
|---|---|---|
| `{"error":"unauthorized","message":"Autenticação obrigatória."}` | `401` | Missing, malformed, unknown, logged-out, or expired session cookie (malformed/expired/invalid cookie is cleared with `Max-Age=0`; never `500`) |

---

### Endpoint: Logout
- **Method:** `POST`
- **Path:** `/api/auth/logout`
- **Authentication:** Cookie (`catraca_session`, optional — idempotent when cookie is absent or already revoked)

**Response (Success - 200):**
Deletes the matching `sessions` row immediately (when a valid cookie token is present) and sets `Set-Cookie: catraca_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`.

```json
{
  "ok": true
}
```

---

### Endpoint: Organizer Access Check (`R13`)
- **Method:** `GET`
- **Path:** `/api/organizer/me`
- **Authentication:** Registered inside a child scope protected by `registerOrganizerScope(app)` (`onRequest` → `requireOrganizer`). Never accepts `X-Api-Key`.

**Response (Success - 200):**
```json
{
  "user": {
    "id": "usr_orga",
    "name": "Organizador A",
    "email": "orga@demo.catraca",
    "role": "organizer"
  }
}
```

**Error Codes:**

| Error Body | HTTP Status | Description |
|---|---|---|
| `{"error":"unauthorized","message":"Autenticação obrigatória."}` | `401` | Visitor without valid session cookie (including requests sending only `X-Api-Key`) |
| `{"error":"forbidden","message":"Acesso restrito a organizadores."}` | `403` | Authenticated `participant` attempting to access any route inside `registerOrganizerScope` |

---

### Plugin Contract: `registerOrganizerScope(app)` (`R13`, consumed by `F01`, `F02`, `F05`, `F06`)
- Exported from `apps/api/src/plugins/session-auth.ts`: `registerOrganizerScope(app: FastifyInstance): void`.
- Attaches `app.decorateRequest("user", null)` (if absent) and an `onRequest` hook running `requireOrganizer` on every route registered in that encapsulated child scope:
  - Missing, malformed, revoked, or expired `catraca_session` cookie (even if `X-Api-Key` header is present) → `401 {"error":"unauthorized","message":"Autenticação obrigatória."}`.
  - Authenticated session with `role !== "organizer"` → `403 {"error":"forbidden","message":"Acesso restrito a organizadores."}`.
  - Authenticated session with `role === "organizer"` → populates `request.user` and continues.

---

### Plugin Contract: `registerPartnerAuth(app)` (`ADR-003`, consumed by `F04`)
- Exported from `apps/api/src/plugins/partner-auth.ts`: `registerPartnerAuth(app: FastifyInstance): void` (called exclusively inside the encapsulated route plugin of `/api/partner/*`).
- **`onRequest` hook (runs before body parsing):**
  - Reads `request.headers["x-api-key"]` (must be a non-empty string).
  - Computes `sha256Hex(rawKey)` and queries `SELECT id, label FROM partner_api_keys WHERE key_hash = $1 AND active = true`.
  - If missing, inactive, or not found (even when a valid `catraca_session` cookie is present or the body is malformed JSON / wrong `Content-Type`), immediately sends `401` with exact body `{"error":"unauthorized"}` and returns `reply` to short-circuit body parsing.
- **Scoped `setErrorHandler` (runs only after `onRequest` succeeds):**
  - Handles **only** Fastify parser/content-type errors: `error instanceof SyntaxError` or `error.code?.startsWith("FST_ERR_CTP_")` (covering malformed JSON syntax, empty JSON body `FST_ERR_CTP_EMPTY_JSON_BODY`, and unsupported media type such as `Content-Type: text/plain` / `application/xml` `FST_ERR_CTP_INVALID_MEDIA_TYPE`), returning `422` with exact body `{"error":"invalid_request"}`.
  - Note: because Fastify registers a default `text/plain` parser, `registerPartnerAuth` removes the `text/plain` content-type parser in its encapsulated scope (or rejects non-`application/json` payloads on requests with body via `FST_ERR_CTP_INVALID_MEDIA_TYPE`) so `Content-Type: text/plain` is mapped cleanly to `422 {"error":"invalid_request"}` after key verification.
  - Does **not** intercept generic `statusCode === 400` errors from non-parser sources; unexpected errors return `500 {"error":"internal_error"}`.

---

## 6. Data Model

### Table: `users`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`usr_<16hex>` or seeded deterministic ID) |
| `name` | `text` | No | - | Display name |
| `email` | `text` | No | - | Trimmed, lowercased user email |
| `password_hash` | `text` | No | - | `scrypt$16384$<saltHex>$<hashHex>` |
| `role` | `text` | No | - | `'participant'` or `'organizer'` |
| `created_at` | `timestamptz` | No | `now()` | Account creation timestamp |

**Indexes & Constraints:**

| Name | Type | Definition | Purpose |
|---|---|---|---|
| `users_pkey` | PRIMARY KEY | `id` | Unique user identifier |
| `users_role_check` | CHECK | `role IN ('participant', 'organizer')` | Enforces closed role enum |
| `idx_users_email_lower` | UNIQUE INDEX | `(lower(email))` | Case-insensitive email uniqueness |

---

### Table: `sessions`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `token_hash` | `text` | No | - | SHA-256 hex digest of the 32-byte raw session token |
| `user_id` | `text` | No | - | FK to `users(id)` (`ON DELETE CASCADE`) |
| `expires_at` | `timestamptz` | No | - | Session expiration timestamp |
| `created_at` | `timestamptz` | No | `now()` | Session creation timestamp |

**Indexes & Constraints:**

| Name | Type | Definition | Purpose |
|---|---|---|---|
| `sessions_pkey` | PRIMARY KEY | `token_hash` | Direct O(1) session lookup by token hash |
| `sessions_user_id_fkey` | FOREIGN KEY | `user_id REFERENCES users(id) ON DELETE CASCADE` | Referential integrity |
| `idx_sessions_user_id` | INDEX | `(user_id)` | Efficient cleanup/lookup per user |

---

### Table: `partner_api_keys`

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `id` | `text` | No | - | Primary key (`key_demo_partner` for seeded key) |
| `key_hash` | `text` | No | - | SHA-256 hex digest of raw `X-Api-Key` value |
| `label` | `text` | No | - | Human-readable partner label |
| `active` | `boolean` | No | `true` | Allows disabling a key without deleting history |
| `created_at` | `timestamptz` | No | `now()` | Creation timestamp |

**Indexes & Constraints:**

| Name | Type | Definition | Purpose |
|---|---|---|---|
| `partner_api_keys_pkey` | PRIMARY KEY | `id` | Primary key |
| `partner_api_keys_key_hash_key` | UNIQUE | `(key_hash)` | Fast lookup and duplicate prevention |

---

### Migration: `apps/api/migrations/001_auth_and_partner_keys.sql`

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('participant', 'organizer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_users_email_lower ON users (lower(email));

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);

CREATE TABLE partner_api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 7. Testing Strategy

### Test File Structure

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/auth/crypto.test.ts` | Unit | `hashPassword`, `verifyPassword`, `generateSessionToken`, `sha256Hex`, `parseCookie`, cookie builders | 100% of crypto format, salt randomness, verification, malformed cookie safety, and cookie attributes |
| `apps/api/src/db/seed.test.ts` | Integration (against isolated `catraca_test`) | `001_auth_and_partner_keys.sql` + `runSeed` | Idempotency on double run, skip-hashing on existing users (hashes unchanged on 2nd run), exact seeded accounts/roles, `scrypt$16384$...` format, partner key hash |
| `apps/api/src/routes/auth.test.ts` | Integration (`buildApp({ pool })` + `app.inject` against `catraca_test`) | Register (atomic tx, concurrent `23505` → `409`, ignored `role`), login (invalid `Content-Type`/malformed JSON → `422`, constant-time `401`), me (expired & malformed cookie → `401`), logout (with and without cookie), `/api/organizer/me` RBAC | 100% of auth status codes, concurrency race on register, cookie attributes, DB session hash & deletion, `R13` |
| `apps/api/src/plugins/partner-auth.test.ts` | Integration (`buildApp({ pool })` + `app.inject` against `catraca_test`) | Isolated `registerPartnerAuth` and `registerOrganizerScope` | `401 unauthorized` on missing/wrong key or cookie-only, `401` before body parse on invalid key + malformed JSON/`text/plain`, `422 invalid_request` on valid key + malformed JSON / empty JSON / `Content-Type: text/plain`, generic non-parser error not remapped, `registerOrganizerScope` enforces `401`/`403`/`200` across multiple routes |

### Test Functions

**`apps/api/src/auth/crypto.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `hashes password in scrypt$16384$salt$hash format with unique per-user salts` | Hashes the same password twice | Both match `/^scrypt\$16384\$[0-9a-f]{32}\$[0-9a-f]{128}$/`, salts differ, `verifyPassword` returns `true` for right password and `false` for wrong password |
| `generates 32-byte random session tokens and SHA-256 digests` | Generates two tokens | Both are 64 hex chars, distinct, and `sha256Hex(token)` is 64 hex chars differing from raw token |
| `builds HttpOnly SameSite=Lax Path=/ cookie without Secure flag and handles malformed Cookie headers` | Calls cookie builders and `parseCookie` on malformed strings (`"===; bad"`) | Contains `HttpOnly`, `SameSite=Lax`, `Path=/`, omits `Secure`, clear sets `Max-Age=0`, malformed input never throws |

**`apps/api/src/db/seed.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `seeds Organizador A, Organizador B, Participante, and Partner API key idempotently without re-hashing existing users` | Runs migrations + `runSeed(pool)` twice consecutively on `catraca_test`, inspecting stored `password_hash` before and after 2nd run | Zero errors, exact 3 seeded users with expected roles and unchanged `scrypt$16384$...` hashes (`verifyPassword("catraca123", hash)` true), exact 1 active `partner_api_keys` row matching `sha256Hex("demo-catraca-partner-key")` |

**`apps/api/src/routes/auth.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `registers participant atomically, normalizes email, stores scrypt hash and hashed session token, and sets non-Secure HttpOnly cookie` | `POST /api/auth/register` with `"  Nova@Example.com  "` | Status `201`, `user.email === "nova@example.com"`, `user.role === "participant"`, `Set-Cookie` has `HttpOnly; SameSite=Lax; Path=/` and no `Secure`, DB `users.password_hash` matches `scrypt$16384$...`, DB `sessions.token_hash` equals `sha256Hex(rawCookie)` (raw token never in DB) |
| `ignores client-supplied role in register payload (always creates participant)` | `POST /api/auth/register` with `{ name, email, password, role: "organizer" }` | Status `201`, response and DB row both have `role === "participant"`, calling `/api/organizer/me` with returned cookie returns `403` |
| `rejects duplicate registration differing by email case or whitespace with 409 and exact message` | Registers `Ana@Example.com`, then registers `  ana@example.com  ` | Second call returns `409` with `{ error: "email_already_registered", message: "Este e-mail já está cadastrado." }` and leaves user count unchanged |
| `handles 5 concurrent registrations for the same email cleanly (1x 201, 4x 409, zero 500)` | Fires 5 parallel `Promise.all` `POST /api/auth/register` requests with case/whitespace variants of the same email | Exactly `1` response is `201` and `4` responses are `409`; zero `500` responses; exactly `1` row persisted in `users` and `1` in `sessions` |
| `rejects invalid registration payload with 422` | Empty name, invalid email, password `< 6` chars | Returns `422` and inserts no row |
| `logs in seeded organizer and returns current user via GET /api/auth/me` | `POST /api/auth/login` with `orga@demo.catraca` / `catraca123`, then `GET /api/auth/me` | `200`, cookie set, `/api/auth/me` returns `{ user: { email: "orga@demo.catraca", role: "organizer" } }` |
| `rejects wrong password and unknown email with identical 401 and no cookie` | Calls login with wrong password and nonexistent email | Both return `401` with identical body and no `Set-Cookie` |
| `rejects login with invalid Content-Type or malformed JSON with 422 (never 500)` | Sends `POST /api/auth/login` with `Content-Type: text/plain` body `"hello"` and with `Content-Type: application/json` body `"{bad"` | Both return `422` without `500` |
| `logout deletes session row immediately, revokes cookie, and is idempotent without cookie` | Logs in, calls `POST /api/auth/logout`, replays cookie on `/api/auth/me`, and calls `POST /api/auth/logout` again without any cookie | First logout returns `200` and deletes `sessions` row; replayed `/api/auth/me` returns `401`; cookie-less logout returns `200` with `Max-Age=0` |
| `rejects expired session cookie and malformed cookie token with 401 and clears cookie` | Tests expired DB row (`expires_at = now() - interval '1 minute'`) and malformed cookie (`catraca_session=%%%not-hex%%%`) on `GET /api/auth/me` | Both return `401` (never `500`), set `Max-Age=0` clear cookie, and delete expired row |
| `enforces R13 role checks on /api/organizer/me` | Calls `GET /api/organizer/me` as visitor, participant, partner-key-only, and organizer | Visitor → `401`, participant → `403`, partner `X-Api-Key` only → `401`, organizer → `200` |

**`apps/api/src/plugins/partner-auth.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `rejects missing key, wrong key, and valid session cookie with 401 unauthorized` | Registers probe route with `registerPartnerAuth` in child scope and injects requests | All three return `401` with exact body `{ error: "unauthorized" }` |
| `returns 401 unauthorized for invalid key + malformed JSON or text/plain before body parsing` | `POST` raw `"{invalid"` (`application/json`) and `"raw"` (`text/plain`) with wrong/missing `X-Api-Key` | Both return `401` with exact body `{ error: "unauthorized" }` (never `400`, `415`, or `422`) |
| `returns 422 invalid_request for valid key + malformed JSON, empty JSON, or Content-Type text/plain` | `POST` raw `"{invalid"`, empty `application/json`, and `"raw"` (`Content-Type: text/plain`) with valid seeded `X-Api-Key` | All three return `422` with exact body `{ error: "invalid_request" }` (never `400` or `415`) |
| `allows valid seeded X-Api-Key with valid JSON without affecting sibling cookie routes` | `POST` valid JSON with valid `X-Api-Key` alongside sibling auth routes | Partner route returns `200`; sibling web route is untouched by partner hook/error handler |
| `registerOrganizerScope enforces 401/403/200 across all routes mounted inside the scope` | Registers two dummy routes inside a child scope using `registerOrganizerScope` | Both routes return `401` for visitor/`X-Api-Key`, `403` for participant, and `200` for organizer without per-route guards |
