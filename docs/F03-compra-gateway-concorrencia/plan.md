# Implementation Plan: F03 — Núcleo de Compra, Gateway Simulado, Concorrência e Meus Ingressos

**Prerequisites:**
- `F00`, `F01`, and `F02` completed (`buildApp`, route autoload, versioned SQL migration runner, `requireParticipant`, `registerOrganizerScope`, `findOwnedEventOr404`, `StorefrontPage`, `EventManagePage`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`)
- Node.js LTS (`>= 20`), npm, Docker with Compose v2, `curl`
- Binding architectural constraints: `ADR-001` (all writes to `tickets` and `events.capacity` strictly inside `apps/api/src/domain/tickets/` using allowed filenames and transaction `client` only; lock order `events → payment_jobs → tickets`), `ADR-002` (SQL `run_at`, `2.0–4.0 s` / `30.0–39.0 s` default delays, `100 ms` recursive `setTimeout` `SKIP LOCKED` poller, conditional `pending` update + unconditional `done_at`), `ADR-003`, `ADR-004`
- Environment variables: `COMPOSE_PROJECT_NAME` (`catraca`), `PORT` (`3000`), `DB_PORT` (`54329`), `DATABASE_URL`; test-only overrides `GATEWAY_FAST_MS` and `GATEWAY_POLL_MS` (never set in `docker-compose.yml` or `scripts/up.sh`)
- Confirm current Fastify, `pg`, and Zod APIs with Context7 before coding (per `AGENTS.md`)

---

### Stage 1: Final Schema Migration, Pool Sizing, and Simulated Gateway

**1. Tickets and Payment Jobs Migration** - Add the third and final versioned SQL migration creating the `tickets` and `payment_jobs` tables with all status checks, check-in timestamp support, foreign keys, uniqueness rules, composite occupancy index, participant listing index, and partial pending-job index so Waves 4 and 5 require zero schema migrations. Tune the central PostgreSQL connection pool size for 30-request concurrency bursts as detailed in the spec.

**2. Simulated Gateway Module** - Implement the standalone simulated payment scheduling module outside the ticket write-boundary directory, mapping 4-digit card endings to approval or decline outcomes with bounded randomized delays in default mode and supporting the test-only fast override. Add unit coverage for all card profiles and environment override behavior as specified in the spec.

### Stage 2: Transactional Write Boundary and Payment Poller

**3. Seat Reservation, Occupancy Helper, and Capacity Update** - Implement the centralized ticket write-boundary modules for pessimistic seat reservation (supporting both authenticated participant and channel-neutral partner purchases while rejecting invalid card numbers prior to opening a transaction and never storing full card numbers), shared seat availability calculation, and atomic organizer capacity editing under the event row lock. Verify schema constraints, 30-way reservation bursts, and concurrent purchase-versus-capacity-edit races against PostgreSQL as described in the spec.

**4. Recursive Payment Poller and Server Lifecycle** - Implement the in-process recursive polling worker inside the ticket write boundary that claims due jobs without blocking concurrent workers, transitions only pending tickets, unconditionally marks jobs done, survives transient errors, and drains active work on shutdown. Wire optional poller startup and shutdown draining into the application factory and live server entrypoint, and verify default-mode latency, restart recovery, and dual-worker safety per the spec.

### Stage 3: HTTP API Routes

**5. Storefront Availability and Organizer Capacity Wiring** - Extend the public storefront listing route to compute and return available seats per published event, and extend the organizer event edit route and request schema to delegate capacity modifications atomically to the transactional capacity updater while preserving historical ticket prices on price edits. Update the existing event and organizer route suites to align with the extended response and edit behavior defined in the spec.

**6. Participant Purchase and My Tickets Routes** - Add the autoloaded participant routes for single-ticket storefront purchases and listing owned tickets with event metadata and snapshot prices, enforcing participant-only session access and strict validation-before-reservation error ordering. Cover validation, role isolation, logout revocation, ticket ownership isolation, and 30-way HTTP concurrency bursts as detailed in the spec.

### Stage 4: Web UI

**7. API Client, Storefront Purchase Flow, and Sold-Out State** - Extend the web API client with typed purchase, participant ticket, capacity edit, and seat availability contracts, and update the storefront page to display available seats, render the exact sold-out label in place of the purchase action when zero seats remain, prompt visitors to sign in, and let signed-in participants submit a 16-digit card and transition immediately to their tickets page. Reference the spec's Component Overview and API Contracts for UI state behavior.

**8. My Tickets Page and Organizer Capacity Form** - Replace the placeholder participant tickets view with the live "Meus ingressos" page displaying event names, exact Portuguese status labels, and unique check-in codes, and expose the capacity input on the organizer event management form with error feedback when reducing capacity below occupied seats. Reference the spec for exact status labels and form wiring.

### Stage 5: Continuous E2E Step and Documentation Sync

**9. Default-Mode Purchases E2E Step** - Add the reserved `30-` E2E script exercising participant signup/login, fast confirmation within 5 seconds, fast and slow card declines releasing seats, 30-way concurrent purchase bursts, capacity reduction rejection and increase acceptance, historical price snapshot preservation, and pending job resolution across an API restart against the default-mode stack.

**10. Artifact Map and Full Gate Verification** - Update the artifact map in `AGENTS.md` to list the new purchase, gateway, domain, and UI modules, then run the complete project gates and live E2E regression flow from a clean bring-up. Progress tracking (`implementing` → `implemented`) is managed automatically by the `/implement` workflow.
