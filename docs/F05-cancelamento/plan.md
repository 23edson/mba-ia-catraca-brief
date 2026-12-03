# Implementation Plan: F05 — Cancelamento de Eventos e Estorno Assíncrono

**Prerequisites:**
- `F00`, `F01`, `F02`, and `F03` completed on the branch base (`buildApp` route autoload, final database migrations, `registerOrganizerScope`, `findOwnedEventOr404`, `reserveSeat`, `updateCapacity`, `payment-poller`, `StorefrontPage`, `MyTicketsPage`, `EventManagePage`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`)
- Node.js LTS (`>= 20`), npm, Docker with Compose v2, `curl`
- Binding architectural constraints: `ADR-001` (all ticket mutations strictly inside the ticket write-boundary directory using only the transaction client and global lock hierarchy), `ADR-002` (never touch payment jobs during cancellation; preserve conditional pending transitions and unconditional job completion), `ADR-003` (centralized ownership isolation and single-port runtime), `ADR-004` (independent empty-context evaluation and immutable reports)
- Isolated Wave 4 worktree environment variables when running alongside `F04`: `COMPOSE_PROJECT_NAME=catraca_f05`, `PORT=3005`, `DB_PORT=5435`
- Confirm current Fastify and node-postgres APIs via Context7 before coding (per `AGENTS.md`)

---

### Stage 1: Transactional Event Cancellation Domain

**1. Transactional Cancellation and Deterministic Ticket Lock Order** - Create the standalone event cancellation module inside the centralized ticket write-boundary directory (leaving existing reservation and barrel files untouched for parallel Wave 4 safety) so that cancelling a published event locks the owned event row, records the cancelled state, and atomically transitions confirmed and pending tickets across all sales channels without touching payment jobs. Align intra-table ticket lock ordering between batch cancellation and the payment poller so concurrent multi-ticket cancellation bursts never deadlock. Reference the spec's Technical Decisions, Component Overview, and Data Model for exact transaction semantics and invariants.

### Stage 2: Organizer Cancellation HTTP Endpoint

**2. Autoloaded Organizer Cancel Route** - Add a dedicated autoloaded organizer route module under the organizer session scope and centralized ownership guard to expose the irreversible event cancellation endpoint while tolerating bodyless requests. Enforce strict authentication, malformed-payload, ownership-isolation, and event-lifecycle precedence, returning the cancelled event payload with zero available seats and transitioned ticket counts as specified in the spec's API Contracts.

### Stage 3: Organizer Management Page Cancellation UI

**3. Web API Client and Management Page Cancel Flow** - Extend the typed web API client with the event cancellation call and add an inline two-step confirmation control on the per-event organizer management page exclusively for published events. Upon confirmation, update the page state immediately so the cancelled badge is shown, editing and saving controls are disabled, and publication or cancellation actions are no longer offered, following the spec's Component Overview.

### Stage 4: Default-Mode E2E Step and Gate Verification

**4. Default-Mode Cancellation E2E Step** - Add the reserved `50-` E2E regression script exercising event cancellation against the live default-mode stack with both fast-approved and slow-pending purchases, verifying storefront removal, blocked edits and purchases, rapid refund and cancellation transitions, and immutability after the slow gateway window elapses as described in the spec.

**5. Full Gate Verification** - Execute the project quality gates across typechecking, linting, automated unit/integration/concurrency suites, and mechanical ADR guards to confirm zero regressions in the isolated worktree. Progress tracking (`implementing` → `implemented`) is managed automatically by the `/implement` workflow.
