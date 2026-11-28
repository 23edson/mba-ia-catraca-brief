# Implementation Plan: F01 — Autenticação, Sessões, Seed e Controle de Acesso

**Prerequisites:**
- `F00` completed (`buildApp`, `pg.Pool`, SQL migration runner, `./scripts/up.sh`, `./scripts/down.sh`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`)
- Node.js LTS (`>= 20`), npm, Docker with Compose v2, `curl`
- Binding architecture decisions: `ADR-003` (sessions, `crypto.scrypt`, isolated auth plugins, `R13`) and `ADR-004` (independent evaluation)
- Environment variables (optional, with defaults): `COMPOSE_PROJECT_NAME` (`catraca`), `PORT` (`3000`), `DB_PORT` (`54329`), `DATABASE_URL`

---

### Stage 1: Auth Schema, Cryptography Helpers, and Idempotent Seed

**1. Authentication Database Migration** - Add the first versioned SQL migration creating the user accounts, persistent sessions, and partner API keys tables with case-insensitive email uniqueness and role integrity constraints. Reference the spec for table structure, indexes, and constraints.

**2. Cryptography, Cookie Helpers, and Unit Tests** - Implement the native password hashing, constant-time verification, opaque session token hashing, and malformed-safe HTTP cookie serialization utilities without adding external dependencies. Add the unit test suite defined in the spec covering hash format, unique salts, token digests, malformed cookie parsing, and cookie flags.

**3. Idempotent Demo Seed and Seed Tests** - Extend the seed entrypoint to skip redundant password hashing for already-existing accounts while inserting Organizador A, Organizador B, Participante Demo, and the demo Partner API key idempotently. Add the integration test verifying double-run idempotency, unchanged existing hashes, and active partner key persistence against the isolated test database.

### Stage 2: Isolated Fastify Auth Plugins and HTTP Endpoints

**4. Isolated Session, Organizer Scope, and Partner Authentication Plugins with Tests** - Implement the cookie-session authentication plugin with role guards and reusable `registerOrganizerScope` (`organizerScope`) for structural `R13` enforcement across `/api/organizer/*`, plus the isolated `registerPartnerAuth` plugin executing before body parsing with a parser-only malformed-JSON/invalid-media-type `422` error handler. Add the plugin isolation integration tests defined in the spec covering zero cross-inheritance, `organizerScope` protection, and strict `401` before `422` precedence including `text/plain`.

**5. Auth and Organizer Access HTTP Routes with Integration and Concurrency Tests** - Implement the autoloaded authentication route plugin exposing atomic transactional participant registration (ignoring any client-supplied role and mapping duplicate-key conflicts directly to `409`), login with invalid-content-type handling, idempotent logout, session introspection, and the scoped organizer access check endpoint. Add the full HTTP integration test suite defined in the spec including concurrent duplicate registration tests, privilege-escalation rejection, malformed/expired cookie handling, and `R13` role enforcement.

### Stage 3: Minimal Web Authentication UI and Loading-Safe Organizer Guard

**6. Frontend Client Router, Navigation Shell, Auth Pages, Global 401 Reset, and Organizer Guard** - Implement the typed API client with global `401` session reset, lightweight History API router, role-aware navigation bar, participant signup page, login page, logout action, and loading-safe organizer route guard in `apps/web/`. Ensure organizer routes render empty while session state is loading and redirect or block visitors and participants with zero organizer content rendered.

### Stage 4: Continuous E2E Step and Documentation Sync

**7. F01 E2E Regression Step and Credentials Documentation** - Add the fail-fast `10-auth.sh` E2E step script exercising seeded credentials, registration, case-variant duplicate rejection, role-escalation rejection, logout invalidation, and organizer RBAC isolation against the live single-port stack, and update `AGENTS.md` with the demo seed password so all harness scripts and documentation stay synchronized.
