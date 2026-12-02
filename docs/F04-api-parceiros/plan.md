# Implementation Plan: F04 — API de Parceiros (Contrato Fixo)

**Prerequisites:**
- `F00`, `F01`, `F02`, and `F03` completed on the base commit (`buildApp` route autoload, `registerPartnerAuth`, `events` / `tickets` / `payment_jobs` migrations, `reserveSeat`, `computeAvailableSeats`, `startPaymentPoller`, `StorefrontPage`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`)
- Node.js LTS (`>= 20`), npm, Docker with Compose v2, `curl`, `xargs`
- Binding architectural constraints: `ADR-001` (delegate all ticket reservations exclusively to `reserveSeat` without writing SQL against `tickets` or `events.capacity` outside `apps/api/src/domain/tickets/`), `ADR-002` (never persist full card numbers and never set gateway overrides in default startup configs), `ADR-003` (`X-Api-Key` validation in `onRequest` + parser/Zod `422` boundary before domain calls), `ADR-004`, and Wave 4 isolation (do not edit shared files touched by `F05`)
- Isolated worktree environment variables when running alongside `F05`: `COMPOSE_PROJECT_NAME=catraca_f04`, `PORT=3004`, `DB_PORT=5434` (defaults `catraca` / `3000` / `54329` remain supported)
- Confirm Fastify and Zod request-lifecycle and schema validation behavior via Context7 before coding (per `AGENTS.md`)

---

### Stage 1: Fixed-Contract Partner API Routes and Integration Suite

**1. Partner API Route Plugin** - Create the autoloaded Partner API route module inside an encapsulated Fastify scope protected by the existing partner authentication plugin so missing or invalid keys are rejected before body parsing across all endpoints. Implement published event listing with shared seat-availability calculation, single-ticket channel-neutral purchase with manual payload validation prior to transactional seat reservation, and cross-channel ticket status lookup with check-in state mapping, strictly matching the exact JSON shapes and error precedence defined in the spec.

**2. Partner API Integration and Concurrency Tests** - Add the dedicated Partner API integration suite verifying authentication and cookie isolation across all three routes, malformed-payload and field-validation precedence ahead of event lookup, unavailable-event handling, cross-channel seat pool sharing and ticket querying across all lifecycle states, card number non-persistence, and two independent rounds of 30 simultaneous purchase requests on 5-seat events as detailed in the spec.

### Stage 2: Default-Mode E2E Regression Step and Gate Verification

**3. Partner API Default-Mode E2E Step and Full Gates** - Add the reserved `40-` E2E script exercising authentication failures, validation and unavailable-event error precedence, draft-versus-published catalog visibility, fast confirmation within 5 seconds, declined-purchase seat release, cross-channel ticket lookup, and two consecutive 30-way parallel `curl` purchase bursts against fresh 5-seat events on the live default-mode stack. Run the full project quality gates and continuous E2E regression flow (plus a browser smoke check of cross-channel sold-out state on the storefront) without modifying shared repository files outside this feature's scope.
