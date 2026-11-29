# Implementation Plan: F02 — Gestão de Eventos e Vitrine Pública

**Prerequisites:**
- `F00` and `F01` completed (`buildApp`, route autoload, migration runner, `registerOrganizerScope`, seed, `OrganizerGuard`, History router, `apiRequest`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`)
- Node.js LTS (`>= 20`), npm, Docker with Compose v2, `curl`
- Binding decisions: `ADR-001` (never write `events.capacity` outside `domain/tickets/`), `ADR-003` (ownership guard, `404` isolation), `ADR-004`
- Environment variables (optional, with defaults): `COMPOSE_PROJECT_NAME` (`catraca`), `PORT` (`3000`), `DB_PORT` (`54329`), `DATABASE_URL`
- Confirm current Fastify/Zod APIs with Context7 before coding (per `AGENTS.md`)

---

### Stage 1: Schema and Ownership Guard

**1. Events Migration** - Add the second versioned SQL migration creating the final `events` table with status, capacity and price integrity checks and the two list indexes. Reference the spec's Data Model for structure.

**2. Ownership Guard and Event Serializer** - Create the events domain module holding the event row type, JSON serializer, shared `404` body, the single owner-filtered lookup and its Fastify `404` helper. Add its integration test file covering the guard and the schema constraints.

### Stage 2: HTTP API

**3. Public Storefront Route** - Add the autoloaded public route listing only published events in the minimal public shape and ordering defined in the spec. Add its integration test file.

**4. Organizer Event Routes** - Add the autoloaded organizer route file, registered entirely inside the organizer scope, with create, list, read, edit and publish handlers, exported request schemas (commented as the extension point for `F03`'s capacity field), request validation, validation/ownership/state precedence and the race-safe conditional updates described in the spec. Add the integration test file including the isolation, RBAC and cancel-race cases.

### Stage 3: Web UI

**5. BRL/Date Helpers and API Client** - Add the money parsing/formatting helper and the date/time-input-to-ISO conversion helper with unit tests, enable web unit tests (node environment, no DOM dependency) in the root test configuration, and add typed event helpers to the existing API client.

**6. Storefront Page** - Replace the placeholder home view with the public event list (name, date/time, location, price in BRL) and its empty state.

**7. Organizer List and New-Event Form** - Build the organizer area page with the own-events list, status labels, links to each management URL and the creation form with inline validation messages.

**8. Event Management Page and Routing** - Build the per-event management page (edit form without capacity, save, publish, cancelled-state locking, "Evento não encontrado" on `404`) and wire both organizer pages and the storefront into the app shell behind the existing organizer guard.

### Stage 4: E2E Step and Documentation Sync

**9. Continuous E2E Step** - Add the `20-` events step to the E2E directory exercising create, publish, storefront visibility, edit, cross-organizer `404` and RBAC against the live default-mode stack, following the existing step style.

**10. Docs and Gate Verification** - Update the artifact map in `AGENTS.md` and run the full gates and E2E flow from a clean bring-up. Progress state (`implementing` → `implemented`) is written by the `/implement` flow itself; only the independent evaluator may set `done`.
