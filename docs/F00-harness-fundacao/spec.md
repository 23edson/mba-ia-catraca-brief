# Technical Specification: F00 — Harness Mínimo e Fundação

**Feature ID:** `F00` · **Wave:** `0` (Foundation) · **Complexity:** `medium`  
**Binding ADRs:** [ADR-001](../decisions/ADR-001-concorrencia-reserva-vagas-r07.md), [ADR-002](../decisions/ADR-002-gateway-simulado-assincrono-e-cancelamento-r06-r08-r11.md), [ADR-003](../decisions/ADR-003-camada-http-postgres-sessao-e-fronteira-web-api-r13.md), [ADR-004](../decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md)

---

## 1. Technical Overview

### What
Establishes the minimal npm workspaces monorepo (`apps/api` and `apps/web`) with committed `package-lock.json`, single-port Fastify + Vite/React runtime (`$WEB == $API`), centralized `pg.Pool` factory, package-relative versioned SQL migration runner, idempotent seed entrypoint, lexical route autoloader (`apps/api/src/routes/`), parameterized Docker Compose stack (`DB_PORT` default `54329`), four self-contained harness scripts (`up.sh`, `down.sh`, `gates.sh`, `e2e-evaluator-flow.sh`), isolated test database provisioning (`catraca_test`), canonical eval report template (`docs/_templates/eval-report.md`), testable mechanical ADR-001/002/004 guards (`scripts/check-guards.mjs --root <dir> --check <id>`), repository hygiene (`.gitignore`), and updated `AGENTS.md` documentation.

### Why
Every downstream feature (`F01`–`F06`) and every isolated evaluation run (`ADR-004`) require a deterministic, clean-clone single-command bring-up that does not collide with local host PostgreSQL (`5432`), isolated worktree execution (`COMPOSE_PROJECT_NAME`, `PORT`, `DB_PORT`), self-sufficient `gates.sh` execution even when the stack is down without polluting product data, conflict-free route and E2E extension points for parallel Wave 4 (`F04 ∥ F05`), and a single machine-parseable eval report format shared by the evaluator skill and the ADR-004 guard.

### Scope

**Included:**
- Root npm workspaces monorepo (`apps/api`, `apps/web`) in TypeScript (ESM, Node.js LTS compatible), committed `package-lock.json`, Biome linter, Vitest test runner, and `.gitignore`.
- `apps/api`: centralized `pg.Pool` creation, `buildApp({ pool, webDistPath?, routesDir?, logger? })` factory, lexical route autoloader over `apps/api/src/routes/` (ignoring `*.test.*`, `*.spec.*`, `*.d.ts`, `*.map`, with explicit default-export plugin contract), `GET /api/health` route, `@fastify/static` SPA serving with `/api/*` JSON 404 isolation, graceful shutdown (`SIGINT`/`SIGTERM`), package-relative versioned SQL migration runner (`schema_migrations`), and idempotent seed entrypoint (empty no-op ready for `F01`).
- `apps/web`: minimal Vite + React + TypeScript shell compiled to `apps/web/dist` and served by Fastify on the same port.
- `docker-compose.yml` parameterized by `COMPOSE_PROJECT_NAME` (default `catraca`) and `DB_PORT` (default `54329`), PostgreSQL stable image with readiness healthcheck, and zero payment delay overrides.
- Harness scripts:
  - `./scripts/up.sh`: uses `npm ci` when `node_modules` is absent, validates both `PORT` and `DB_PORT` availability before starting, gracefully replaces an existing server of the same `COMPOSE_PROJECT_NAME` without duplicating processes, skips redundant builds when `dist/` is already up to date (overridable with `FORCE_BUILD=1`), runs migrations + seed, and waits for `GET /api/health` `200`.
  - `./scripts/down.sh`: idempotent (exits `0` when nothing is running), verifies PID ownership (`node` + `apps/api/dist/server.js`) before signaling, waits for `PORT` to close, and runs `docker compose -p "$COMPOSE_PROJECT_NAME" down`.
  - `./scripts/gates.sh`: self-manages PostgreSQL — starts `postgres` with `docker compose -p "$COMPOSE_PROJECT_NAME" up -d --wait postgres` if not already running and tears it down via `trap` on exit **only if `gates.sh` started it**; creates/uses isolated database `catraca_test` for automated tests so product DB `catraca` is never polluted; runs typecheck, lint, Vitest, and `scripts/check-guards.mjs`.
  - `./scripts/e2e-evaluator-flow.sh` + `scripts/e2e/steps/00-health.sh`.
- `scripts/check-guards.mjs` accepting `--root <dir>` and `--check <adr001|adr002|adr004|all>` with exact multiline-aware ADR-001 scope, ADR-002 default-mode check, and ADR-004 literal report/progress verification.
- Canonical eval report template `docs/_templates/eval-report.md` and alignment of `.agents/skills/evaluator/SKILL.md` (and `references/report-template.md`) to use it verbatim.
- Updated `AGENTS.md` documenting exact harness commands, worktree env vars, `DB_PORT=54329`, demo seed credentials convention, reserved E2E step prefixes (`00` F00 .. `60` F06), `docs/prd_progress.json` Wave 4 conflict rule, and RTK/Ponytail/Context7 rules (with `GEMINI.md -> AGENTS.md` symlink intact).

**Excluded:**
- Authentication, users, sessions, partner keys, and actual demo seed records (`F01`).
- Domain tables (`events`, `tickets`, `payment_jobs`), write module (`apps/api/src/domain/tickets/`), and simulated payment gateway (`F02`, `F03`).
- Partner API routes, event cancellation, check-in, and organizer dashboard (`F04`, `F05`, `F06`).
- External worktree orchestration scripts (`../scripts/worktree.sh` stays outside the repository; zero dependency on external paths).

### Assumptions & Project Conventions (Established for All Subsequent Features)
- **Persistent-state seeding convention:** versioned SQL migrations in `apps/api/migrations/` (lexical `NNN_<name>.sql`, resolved relative to the `apps/api` package root via `import.meta.url`, never `process.cwd()`) + idempotent seed script in `apps/api/src/db/seed.ts` using `INSERT ... ON CONFLICT DO NOTHING`.
- **Static-input / fixture path convention:** `tests/fixtures/` (for downstream features that require static input files).
- **Test database & configuration convention:** Vitest (`vitest.config.ts`) runs against isolated database `catraca_test` inside the PostgreSQL container (`DATABASE_URL` pointing to `/catraca_test`, never polluting product DB `/catraca`). `GATEWAY_FAST_MS` / `GATEWAY_POLL_MS` are passed strictly inside test commands/suites, never in `docker-compose.yml` or `scripts/up.sh`.
- **Route plugin convention:** every file in `apps/api/src/routes/*.ts` (excluding `*.test.ts`, `*.spec.ts`, `*.d.ts`, `*.map`) exports `export default async function (app: FastifyInstance): Promise<void>`.
- **E2E step prefix convention (collision-free across parallel Wave 4):** `00-` (`F00`), `10-` (`F01`), `20-` (`F02`), `30-` (`F03`), `40-` (`F04`), `50-` (`F05`), `60-` (`F06`).
- **Node runtime convention:** ESM (`"type": "module"`) targeting Node.js LTS (`>= 20`), reproducible via committed `package-lock.json` (`npm ci`).

---

## 2. Architecture Impact

### Affected Components
- Root workspace & tooling: `package.json`, `package-lock.json`, `tsconfig.base.json`, `biome.json`, `vitest.config.ts`, `.gitignore`, `docker-compose.yml`, `AGENTS.md`
- Eval template & skill sync: `docs/_templates/eval-report.md`, `.agents/skills/evaluator/SKILL.md`, `.agents/skills/evaluator/references/report-template.md`
- Backend API (`apps/api/`): `package.json`, `tsconfig.json`, `src/config.ts`, `src/db/pool.ts`, `src/db/migrate.ts`, `src/db/seed.ts`, `src/app.ts`, `src/server.ts`, `src/routes/health.ts`, `migrations/.gitkeep`
- Frontend SPA (`apps/web/`): `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`
- Harness & mechanical guards (`scripts/`): `scripts/up.sh`, `scripts/down.sh`, `scripts/gates.sh`, `scripts/check-guards.mjs`, `scripts/e2e-evaluator-flow.sh`, `scripts/e2e/steps/00-health.sh`

### Component & Runtime Flow

```mermaid
graph TD
    U["CLI / Evaluator"] --> UP["./scripts/up.sh"]
    U --> DN["./scripts/down.sh"]
    U --> GT["./scripts/gates.sh"]
    U --> E2E["./scripts/e2e-evaluator-flow.sh"]

    UP --> DC["docker-compose.yml (PostgreSQL :54329)"]
    UP --> MIG["apps/api/src/db/migrate.ts"]
    UP --> SEED["apps/api/src/db/seed.ts"]
    UP --> BUILD["Incremental Vite + tsc build"]
    UP --> SRV["apps/api/src/server.ts (Single Port :3000)"]

    SRV --> APP["buildApp({ pool })"]
    APP --> AUTO["Route Autoload (apps/api/src/routes/*.ts)"]
    APP --> STAT["@fastify/static (apps/web/dist + SPA fallback)"]
    AUTO --> HLT["GET /api/health"]
    HLT --> POOL["pg.Pool (catraca DB)"]
    MIG --> POOL
    SEED --> POOL

    GT --> TDB["Ensure Postgres + catraca_test DB (cleanup if started)"]
    TDB --> DC
    GT --> VT["Vitest (against catraca_test)"]
    GT --> GRD["scripts/check-guards.mjs (--root, --check)"]
    E2E --> STP["scripts/e2e/steps/NN-*.sh"]
    STP --> SRV
```

---

## 3. Technical Decisions

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| Monorepo, HTTP, DB & Single Port (`ADR-003`) | npm workspaces (`apps/api`, `apps/web`) + committed `package-lock.json` (`npm ci`), Fastify v5 + Zod + `pg` + Vite/React on a single port (`$WEB == $API`) | Unpinned `npm install`, two ports with CORS, Prisma/Drizzle ORM | Manual SQL types for ~5 tables in exchange for reproducible clean-clone installs, zero codegen, zero CORS, and direct `FOR UPDATE` / `SKIP LOCKED` control |
| Default host PostgreSQL port | `DB_PORT` defaults to `54329` (non-standard host port mapped to container `5432`); `up.sh` checks availability of BOTH `PORT` and `DB_PORT` before startup | Default `5432` | Eliminates collisions with any local PostgreSQL already installed on the evaluator's machine |
| Self-contained `gates.sh` & isolated `catraca_test` DB | `gates.sh` starts Compose Postgres with `up -d --wait` if stopped, cleans it up via `EXIT` trap **only** if `gates.sh` started it, creates `catraca_test` in the same container, and runs Vitest strictly against `catraca_test` | Requiring `up.sh` before `gates.sh` or sharing the `catraca` product DB | Zero environment-induced gate failures after `down.sh` and zero test data contamination in product DB `catraca` (protects Evaluator Flow Step 17) |
| `pg.Pool` sizing & lock timeout (`ADR-001` open item) | `max: 20`, `connectionTimeoutMillis: 10000`, `idleTimeoutMillis: 30000`, `lock_timeout: 5000`, `idle_in_transaction_session_timeout: 15000` (native `pg.Pool` options verified via Context7) | Default `max: 10` with no timeout | Supports 30-request concurrency bursts cleanly without exhausting Postgres `max_connections` across parallel worktrees while preventing indefinite lock stalls |
| SPA serving & `/api/*` isolation (`ADR-003`) | `@fastify/static` with `wildcard: false` + custom `setNotFoundHandler` returning `404 {"error":"not_found"}` for `/api` and `/api/*`, and `reply.sendFile('index.html')` for non-API `GET`/`HEAD` (verified via Context7) | `wildcard: true` catch-all static route | Avoids wildcard route shadowing against `/api/*` and guarantees deep links (`/organizador/eventos/:id`) resolve to `index.html` while unknown API paths always return JSON 404 |
| Route autoloading & plugin contract (Ponytail) | ~25-line native `fs.readdir` + sorted dynamic `import()` over `routesDir` filtering strictly for `.ts`/`.js` and excluding `*.test.*`, `*.spec.*`, `*.d.ts`, `*.map`; plugin contract `export default async function (app: FastifyInstance): Promise<void>` | `@fastify/autoload` dependency | Zero extra dependency, safe under Vitest (never imports test files as routes), and parallel Wave 4 branches drop new route files with zero shared-file edits |
| Migrations path resolution | Resolved relative to package root via `fileURLToPath(import.meta.url)` (`../../migrations`) | `path.resolve(process.cwd(), 'apps/api/migrations')` | Works identically from `src/` (Vitest), `dist/` (Node server), or any working directory |
| Incremental build across stacks | `up.sh` skips `npm run build` when `apps/api/dist/server.js` and `apps/web/dist/index.html` exist and are newer than all sources in `apps/*/src` and `apps/web/index.html` (overridable via `FORCE_BUILD=1`); note that two stacks started from the same checkout share `dist/`, whereas separate Git worktrees each own their own `dist/` | Unconditional rebuild on every `up.sh` | Prevents a second stack in the same checkout from overwriting `apps/web/dist` underneath the first running stack and speeds up restarts |
| Safe PID ownership & port-close wait in `down.sh` | PID/log files live at `.runtime/${COMPOSE_PROJECT_NAME}.{pid,log}`; `down.sh` verifies `ps -p "$PID" -o args=` matches `node` + `apps/api/dist/server.js` before sending `SIGTERM`, waits for `PORT` to stop listening, and exits `0` idempotently if nothing is running | Blind `kill "$PID"` or `pkill node` | Prevents killing an unrelated recycled OS PID and avoids race conditions when `up.sh` runs immediately after `down.sh` |
| Linter (Ponytail) | Single `@biomejs/biome` devDependency (`biome lint .`) with minimal `biome.json` | ESLint v9 + `@typescript-eslint` + React plugins (6+ packages) | Single fast binary, zero plugin version conflicts on clean clone |
| Mechanical ADR guards & canonical report format (`ADR-001`, `ADR-002`, `ADR-004`) | Pure Node ESM script `scripts/check-guards.mjs` accepting `--root <dir>` and `--check <adr001\|adr002\|adr004\|all>`, paired with canonical template `docs/_templates/eval-report.md` used by `.agents/skills/evaluator/SKILL.md` | Undocumented report format or unparameterized bash grep | Eliminates format drift between isolated evaluator sessions and the ADR-004 guard, and lets evaluators test negative guard scenarios against temp directories without dirtying the repo |

---

## 4. Component Overview

### Workspace, Templates & Configuration

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `package.json` | New | Root npm workspaces manifest | Declares `workspaces: ["apps/*"]` and root scripts (`build`, `typecheck`, `lint`, `test`) |
| `package-lock.json` | New | Locked dependency graph | Committed lockfile enabling reproducible `npm ci` from clean clone |
| `tsconfig.base.json` | New | Shared TypeScript compiler options | Strict TS, ESM (`NodeNext`), consistent target for Node.js LTS |
| `biome.json` | New | Linter configuration | Recommended Biome lint rules for TS/TSX, ignoring `dist/`, `node_modules/`, `.runtime/` |
| `vitest.config.ts` | New | Test runner configuration | Discovers `apps/api/src/**/*.test.ts` and `scripts/**/*.test.ts` in Node environment |
| `docker-compose.yml` | New | Local PostgreSQL service | Maps `${DB_PORT:-54329}:5432`, `postgres:17-alpine`, `pg_isready` healthcheck, zero payment delay env vars |
| `.gitignore` | New | Repository hygiene | Ignores `node_modules/`, `.env`, `.env.*`, `dist/`, `apps/*/dist/`, `worktrees/`, `.runtime/`, `*.pid`, `*.log`, `coverage/` |
| `docs/_templates/eval-report.md` | New | Canonical eval report template | Defines exact literal headers (`Date`, `Commit`, `Tool`, `Model`, `Isolation`, `Overall`) and per-item verdict headings (`### <ITEM-ID> — PASS\|FAIL\|BLOCKED`) |
| `.agents/skills/evaluator/SKILL.md` | Modified | Evaluator skill alignment | Points Step 7 report generation to `docs/_templates/eval-report.md` (and aligns `references/report-template.md`) so evaluator and ADR-004 guard share one format |
| `AGENTS.md` | Modified | Agent entrypoint documentation | Documents exact `./scripts/{up,down,gates,e2e-evaluator-flow}.sh` commands, worktree env vars (`DB_PORT=54329`), demo seed credentials convention, reserved E2E step prefixes (`00`..`60`), Wave 4 `prd_progress.json` conflict rule, and RTK/Ponytail/Context7 rules |

### Backend (`apps/api/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/api/package.json` | New | API workspace manifest | Dependencies (`fastify`, `@fastify/static`, `pg`, `zod`) and scripts (`build`, `typecheck`, `migrate`, `seed`, `start`) |
| `apps/api/tsconfig.json` | New | API TypeScript config | Extends `../../tsconfig.base.json`, compiles `src/` to `dist/` excluding `*.test.ts` and `*.spec.ts` |
| `apps/api/src/config.ts` | New | Typed environment configuration | Parses `PORT` (`3000`), `HOST` (`127.0.0.1`), `DB_PORT` (`54329`), `DATABASE_URL` (defaults to `postgres://catraca:catraca@127.0.0.1:${DB_PORT}/catraca`), and `WEB_DIST_PATH` |
| `apps/api/src/db/pool.ts` | New | Centralized PostgreSQL pool | Exports `createPool(databaseUrl)` configuring `max: 20`, `connectionTimeoutMillis: 10000`, `idleTimeoutMillis: 30000`, `lock_timeout: 5000`, `idle_in_transaction_session_timeout: 15000` |
| `apps/api/src/db/migrate.ts` | New | Versioned SQL migration runner | Resolves default `migrationsDir` relative to package via `import.meta.url`; creates `schema_migrations`, applies pending `*.sql` lexically in transactions; exports `runMigrations(pool, migrationsDir?)` and CLI entrypoint |
| `apps/api/src/db/seed.ts` | New | Idempotent seed entrypoint | Exports `runSeed(pool)` (no-op returning cleanly in `F00`, extended in `F01`) and CLI entrypoint |
| `apps/api/src/app.ts` | New | Fastify app factory (`ADR-003`) | Exports `buildApp({ pool, webDistPath?, routesDir?, logger? })`; decorates `app.db`, autoloads `routes/*.{ts,js}` lexically ignoring `*.test.*`/`*.spec.*`/`*.d.ts`/`*.map`, serves `webDistPath` via `@fastify/static` (`wildcard: false`) + `/api/*`-safe SPA fallback |
| `apps/api/src/routes/health.ts` | New | Health check route plugin | Autoloaded default-export plugin registering `GET /api/health` (`SELECT 1` on `app.db`) |
| `apps/api/src/server.ts` | New | Process entrypoint | Instantiates pool + `buildApp`, listens on `HOST:PORT`, registers `SIGINT`/`SIGTERM` handlers calling `app.close()` then `pool.end()`, exits non-zero on bind failure |

### Frontend (`apps/web/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `apps/web/package.json` | New | Web workspace manifest | Dependencies (`react`, `react-dom`) and devDependencies (`vite`, `@vitejs/plugin-react`, `@types/react`, `@types/react-dom`) with `build`, `typecheck`, `dev` scripts |
| `apps/web/tsconfig.json` | New | Web TypeScript config | Browser DOM + JSX (`react-jsx`) strict typecheck |
| `apps/web/vite.config.ts` | New | Vite bundler config | Builds static bundle to `apps/web/dist`; optional dev proxy `/api` → `http://127.0.0.1:3000` |
| `apps/web/index.html` | New | SPA HTML entrypoint | Portuguese `lang="pt-BR"`, title `Catraca`, root mount `#root` |
| `apps/web/src/main.tsx` | New | React mount | Mounts `<App />` into `#root` |
| `apps/web/src/App.tsx` | New | Minimal web shell | Renders Catraca heading and status shell (extended by `F01`–`F06`) |

### Harness & Scripts (`scripts/`)

| File Path | New/Modified | Purpose | Key Responsibilities |
|---|---|---|---|
| `scripts/up.sh` | New | Clean-clone bring-up | Runs `npm ci` when deps missing, verifies `PORT` and `DB_PORT` availability (with clear diagnostics), cleanly stops previous server for same `COMPOSE_PROJECT_NAME` if running, starts Compose Postgres with `--wait`, performs incremental build (unless `FORCE_BUILD=1`), runs migrations + seed, starts single-port server, waits for `GET /api/health` `200`, prints `$WEB`/`$API` URL |
| `scripts/down.sh` | New | Scoped idempotent tear-down | Exits `0` if nothing is running; verifies PID matches `node` + `apps/api/dist/server.js` before signaling, waits for `PORT` to close, runs `docker compose -p "$COMPOSE_PROJECT_NAME" down`, removes PID file |
| `scripts/gates.sh` | New | Self-contained quality & ADR gates | Ensures Compose Postgres is running (`up -d --wait`, tearing down on `EXIT` only if started by `gates.sh`), provisions `catraca_test` DB, runs typecheck, lint, Vitest against `catraca_test`, and `node scripts/check-guards.mjs` |
| `scripts/check-guards.mjs` | New | Mechanical ADR-001/002/004 verifier | CLI accepting `--root <dir>` and `--check <adr001\|adr002\|adr004\|all>`, plus exported pure check functions |
| `scripts/e2e-evaluator-flow.sh` | New | Continuous E2E regression runner | Executes `scripts/e2e/steps/[0-9][0-9]-*.sh` in lexical order (`LC_ALL=C`) against running stack in default gateway mode |
| `scripts/e2e/steps/00-health.sh` | New | Foundation E2E step (`00-` prefix) | Verifies `GET /api/health` returns `200`, `GET /` returns SPA HTML, and `GET /api/nonexistent` returns JSON `404` |

### Database

| Migration File | Tables Affected | Operation | Notes |
|---|---|---|---|
| `apps/api/migrations/.gitkeep` | *(none)* | TRACK DIR | `schema_migrations` is bootstrapped automatically by `migrate.ts`; domain migrations begin in `F01` |

---

## 5. API, Guard & Artifact Contracts

### Endpoint: Health Check
- **Method:** `GET`
- **Path:** `/api/health`
- **Authentication:** None (public)

**Response (Success - 200):**

| Field | Type | Description |
|---|---|---|
| `status` | `string` | `"ok"` when API and PostgreSQL are healthy |
| `db` | `string` | `"ok"` when `SELECT 1` succeeds |

**Response Example (200):**
```json
{
  "status": "ok",
  "db": "ok"
}
```

**Error Codes:**

| Code | HTTP Status | Description |
|---|---|---|
| `{"status":"error","db":"unreachable"}` | `503` | PostgreSQL query failed or pool unavailable |

---

### Boundary: Unknown API Path vs SPA Fallback
- **Method:** Any HTTP method on `/api` or `/api/*` (unmatched)
- **Response Example (404):**
```json
{
  "error": "not_found"
}
```
- **Method:** `GET` or `HEAD` on any non-API path without a matching static asset (e.g., `/`, `/organizador/eventos/123`)
- **Response:** `200 OK`, `Content-Type: text/html; charset=utf-8`, serving `apps/web/dist/index.html`.

---

### Route Plugin Contract (`apps/api/src/routes/`)
Every autoloaded file under `apps/api/src/routes/` MUST match `*.ts` (dev/test) or `*.js` (compiled `dist/`), excluding `*.test.*`, `*.spec.*`, `*.d.ts`, and `*.map`, and export a default Fastify plugin function:
- Signature: `export default async function (app: FastifyInstance): Promise<void>`
- Registration order: deterministic lexical (`LC_ALL=C`) filename order.

---

### Guard CLI Contract (`scripts/check-guards.mjs`)
- Invocation: `node scripts/check-guards.mjs [--root <dir>] [--check <adr001|adr002|adr004|all>]`
- Defaults: `--root .`, `--check all`.
- Exit code: `0` when all requested checks pass; `1` when any check fails (printing offending file/feature and violation reason to stderr).

**ADR-001 Guard Rules (`--check adr001`):**
- Scan scope: all `.ts`/`.js` files under `<root>/apps/api/src/**`, **excluding**:
  - `<root>/apps/api/src/domain/tickets/**`
  - `**/*.test.ts`, `**/*.spec.ts`, `**/*.test.js`, `**/*.spec.js`
  - `<root>/apps/api/migrations/**`
- Normalize whitespace (`text.replace(/\s+/g, ' ')`) before regex matching to catch multiline SQL queries.
- Forbidden patterns outside `domain/tickets/`:
  - `INSERT INTO tickets`, `UPDATE tickets`, `DELETE FROM tickets` (case-insensitive)
  - `UPDATE events SET ... capacity =` where `capacity =` appears in the `SET` clause before `WHERE` or `;` (case-insensitive), allowing legitimate non-capacity updates such as `UPDATE events SET name = $1, price_cents = $2 WHERE id = $3`.
- When `<root>/apps/api/src/domain/tickets/` exists, also verify non-test `.ts` files inside it belong to the allowed convention (`reserve-seat.ts`, `update-capacity.ts`, `payment-poller.ts`, `cancel-event.ts`, `check-in.ts`, `index.ts`).
- Passes vacuously when `<root>/apps/api/src/domain/tickets/` does not exist and no forbidden SQL appears in scanned files.

**ADR-002 Guard Rules (`--check adr002`):**
- Inspects `<root>/docker-compose.yml` and `<root>/scripts/up.sh` (ignoring comment-only lines starting with `#`).
- Fails if either file sets `GATEWAY_FAST_MS` or `GATEWAY_POLL_MS` or any payment delay override.

**ADR-004 Guard Rules & Canonical Report/Progress Format (`--check adr004`):**
- Canonical eval report format pinned in `docs/_templates/eval-report.md`:
  - Required literal header lines (non-empty values):
    - `**Date:** <ISO-8601-UTC>`
    - `**Commit:** <7..40-hex-git-sha>`
    - `**Tool:** <tool name and version>`
    - `**Model:** <model name>`
    - `**Isolation:** <isolation attestation>`
    - `**Overall:** clean` or `**Overall:** failed`
  - Required per-item verdict heading for every `<ITEM-ID>` declared in the feature's `contract.md`:
    - `### <ITEM-ID> — PASS` | `### <ITEM-ID> — FAIL` | `### <ITEM-ID> — BLOCKED` (with `MANUAL` / `SKIPPED` also recognized if declared; any non-`PASS` item is incompatible with `**Overall:** clean`).
- Canonical `docs/prd_progress.json` schema verified by guard:
  - Top-level object `{ "schema_version": 1, "prd_path": "docs/PRD.md", "features": { "<ID>": { "status": "pending|implementing|implemented|done|fail", "report_path": "<relative-path|null>", ... } } }`.
- Checks performed against `<root>`:
  1. For every tracked report from `git -C <root> ls-files 'docs/*/evals/eval-*.md'`:
     - `git -C <root> log --format=%h -- "$f"` has **exact count === 1** (immutability).
     - All 6 literal headers (`Date`, `Commit`, `Tool`, `Model`, `Isolation`, `Overall`) exist with valid values (`Overall` is `clean` or `failed`).
     - `git -C <root> cat-file -e <commit-sha>` exits `0`.
     - Every `<ITEM-ID>` (`#### \`<ID>\`` or `##### \`<ID>\``) in the sibling `contract.md` has a matching `### <ITEM-ID> — PASS|FAIL|BLOCKED|MANUAL|SKIPPED` line in the report.
     - If `**Overall:** clean`, zero item verdicts may be `FAIL` or `BLOCKED`.
  2. For every feature in `<root>/docs/prd_progress.json` with `status === "done"`:
     - `report_path` is a non-empty string pointing to an existing file under `<root>`.
     - That report has `**Overall:** clean`.
  3. Passes vacuously when no tracked eval reports exist and no feature in `docs/prd_progress.json` is `done`.

---

## 6. Data Model

### Table: `schema_migrations`
Bootstrapped idempotently (`CREATE TABLE IF NOT EXISTS`) by `apps/api/src/db/migrate.ts` before applying versioned SQL files.

| Column | Type | Nullable | Default | Description |
|---|---|---|---|---|
| `version` | `text` | No | - | Migration filename (e.g., `001_users_sessions.sql`) |
| `applied_at` | `timestamptz` | No | `now()` | UTC timestamp when migration was applied |

**Constraints:**

| Constraint | Type | Definition | Purpose |
|---|---|---|---|
| `schema_migrations_pkey` | PRIMARY KEY | `version` | Guarantees each migration version is recorded once |

**DDL Example:**
```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 7. Testing Strategy

### Test File Structure

| Test File | Test Type | Target | Coverage Goal |
|---|---|---|---|
| `apps/api/src/app.test.ts` | Integration (in-process `app.inject`) | `buildApp`, route autoload + test/declaration filtering, `GET /api/health`, SPA fallback, `/api/*` 404 isolation | 100% of `app.ts` and `health.ts` branches |
| `apps/api/src/db/migrate.test.ts` | Integration (against isolated `catraca_test` PostgreSQL DB) | `runMigrations` package-relative path, lexical ordering, idempotency, rollback on SQL error | 100% of migration runner paths |
| `scripts/check-guards.test.ts` | Unit (temp directories + temp Git repos with inline `-c user.name=... -c user.email=...`) | `checkAdr001WriteBoundary`, `checkAdr002DefaultMode`, `checkAdr004EvalIntegrity`, and `--root`/`--check` CLI | 100% of pass, vacuous-pass, false-positive prevention, and violation branches |

### Test Functions

**`apps/api/src/app.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `health returns 200 when db responds` | Calls `GET /api/health` with working queryable pool | Status `200`, body `{ status: "ok", db: "ok" }` |
| `health returns 503 when db fails` | Calls `GET /api/health` with rejecting pool | Status `503`, body `{ status: "error", db: "unreachable" }` |
| `autoloads all route plugins in routes directory` | Passes temp `routesDir` with 2 default-export route modules to `buildApp` | Both routes respond `200` without editing `app.ts` |
| `autoload ignores *.test.ts, *.spec.ts, *.d.ts, and *.map files` | Passes temp `routesDir` containing valid route + `foo.test.ts`, `bar.d.ts`, `baz.js.map` | Valid route loads; ignored files are never imported |
| `serves SPA index.html on root and deep links` | Passes temp `webDistPath` with `index.html` and calls `GET /` and `GET /organizador/eventos/abc` | Status `200`, `text/html` containing `index.html` content |
| `returns JSON 404 for unknown /api routes instead of index.html` | Calls `GET /api/does-not-exist` | Status `404`, JSON body `{ error: "not_found" }` |

**`apps/api/src/db/migrate.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `applies SQL migrations in lexical order and is idempotent` | Runs `runMigrations` twice on temp SQL files against isolated schema in `catraca_test` | Migrations apply once in order; second run skips all without error |
| `rolls back failed migration without recording version` | Runs `runMigrations` with invalid SQL file against isolated schema in `catraca_test` | Rejects with error; failed version is absent from `schema_migrations` |
| `resolves default migrations directory relative to package regardless of cwd` | Checks default path resolution after temporarily changing `cwd` | Resolved path always ends with `apps/api/migrations` |

**`scripts/check-guards.test.ts`:**

| Test Function | Description | Assertions |
|---|---|---|
| `ADR-001 passes vacuously when domain/tickets does not exist` | Temp workspace with no `domain/tickets/` and no forbidden SQL | Guard returns ok |
| `ADR-001 ignores *.test.ts files containing INSERT INTO tickets` | Temp `apps/api/src/routes/purchase.test.ts` with `INSERT INTO tickets` | Guard returns ok (no false positive) |
| `ADR-001 fails on multiline SQL ticket write outside domain/tickets` | Temp `apps/api/src/routes/bad.ts` with multiline `INSERT INTO\n  tickets` | Guard returns violation naming offending file |
| `ADR-001 fails on multiline UPDATE events setting capacity outside domain/tickets` | Temp `apps/api/src/routes/bad-cap.ts` with `UPDATE events\n SET name = $1, capacity = $2 WHERE id = $3` | Guard returns violation naming offending file |
| `ADR-001 allows UPDATE events modifying non-capacity fields (F02 PATCH)` | Temp `apps/api/src/routes/events.ts` with `UPDATE events SET name = $1, price_cents = $2 WHERE id = $3` | Guard returns ok (no false positive) |
| `ADR-001 allows SQL writes inside apps/api/src/domain/tickets/` | Temp `apps/api/src/domain/tickets/reserve-seat.ts` containing `INSERT INTO tickets` | Guard returns ok |
| `ADR-002 passes when neither docker-compose.yml nor up.sh sets GATEWAY_FAST_MS` | Clean fixtures | Guard returns ok |
| `ADR-002 fails when docker-compose.yml or up.sh sets GATEWAY_FAST_MS` | Fixture setting `GATEWAY_FAST_MS=50` | Guard returns violation naming offending file |
| `ADR-004 passes vacuously when no tracked eval reports exist and no feature is done` | Temp Git repo (`-c user.name=... -c user.email=...`) with `prd_progress.json` all `pending` | Guard returns ok |
| `ADR-004 fails if a tracked report is modified in a second commit` | Temp Git repo committing a report then modifying it in commit 2 | Guard flags immutability violation (`commits != 1`) |
| `ADR-004 fails on invalid Commit SHA, missing header/Isolation/Overall, missing ### <ID> verdict, or done without Overall clean` | Temp Git repo testing each failure condition individually | Guard flags each exact violation with non-zero exit |
| `ADR-004 passes on valid single-commit clean report covering all contract IDs` | Temp Git repo with valid contract + 1-commit `Overall: clean` report (`### <ID> — PASS`) + `done` entry | Guard returns ok |
| `CLI supports --root and --check flags` | Spawns `node scripts/check-guards.mjs --root <tmp> --check adr001` | Exits `0` on valid temp workspace and `1` on violating temp workspace |
