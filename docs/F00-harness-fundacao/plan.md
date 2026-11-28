# Implementation Plan: F00 — Harness Mínimo e Fundação

**Prerequisites:**
- Node.js LTS (`>= 20`) and npm (`>= 10`)
- Docker Engine with Docker Compose v2 (`docker compose`)
- `curl` and `git` (non-shallow repository history)
- Environment variables (optional, with defaults): `COMPOSE_PROJECT_NAME` (`catraca`), `PORT` (`3000`), `DB_PORT` (`54329`), `DATABASE_URL`
- Configuration files: `docs/PRD.md`, `AGENTS.md`, `docs/decisions/ADR-001..004`

---

### Stage 1: Monorepo Scaffold, Tooling, and Database Container

**1. Root Workspace and Tooling Config** - Create the root npm workspaces manifest with committed lockfile, shared TypeScript base config, Biome lint config, Vitest test config, and `.gitignore` to keep build outputs, environment files, worktrees, and runtime PID/log artifacts out of Git. Reference the spec for workspace layout and ignored paths.

**2. Parameterized Docker Compose Stack** - Create `docker-compose.yml` running the stable PostgreSQL image parameterized on the non-colliding default host port with a readiness healthcheck, ensuring zero payment gateway delay overrides are present per ADR-002.

### Stage 2: Backend Foundation and Frontend Shell

**3. Centralized PostgreSQL Pool, Migration Runner, Seed Entrypoint, and DB Tests** - Implement the API configuration loader, centralized connection pool factory with ADR-001 pool and lock timeout settings, package-relative versioned SQL migration runner, and idempotent seed entrypoint inside `apps/api/`. Add the migration runner integration tests defined in the spec targeting the isolated test database.

**4. Fastify App Factory, Route Autoloader, Health Endpoint, and App Tests** - Implement `buildApp` in `apps/api/` with automatic lexical registration of default-export route plugins (ignoring test, declaration, and sourcemap files), the health check route, static SPA asset serving with API 404 JSON isolation, and the server entrypoint with graceful shutdown handling. Add the in-process app, autoload, health, and SPA fallback tests defined in the spec.

**5. Minimal Vite React Web Shell** - Scaffold `apps/web/` with Vite, React, and TypeScript compiling to the static bundle served by the single-port API server, plus optional local dev proxy configuration.

### Stage 3: Mechanical ADR Guards, Report Template, and Harness Scripts

**6. Mechanical ADR-001, ADR-002, and ADR-004 Guard Verifier and Guard Tests** - Implement the standalone Node guard checker supporting target root and single-check CLI flags, multiline-aware ADR-001 write-boundary verification without test or non-capacity false positives, ADR-002 default-mode verification, and ADR-004 report/progress verification against the canonical report format. Add the full unit test suite defined in the spec using isolated temporary directories and self-contained temporary Git repositories.

**7. Harness Lifecycle, Self-Contained Gates, and Continuous E2E Scripts** - Create executable `./scripts/up.sh`, `./scripts/down.sh`, `./scripts/gates.sh`, `./scripts/e2e-evaluator-flow.sh`, and the foundation `scripts/e2e/steps/00-health.sh` step with reproducible dependency install, dual-port conflict diagnostics, incremental builds, safe PID verification with port-close wait, self-managed PostgreSQL with isolated test database in gates, and zero external script dependencies.

### Stage 4: Canonical Eval Template and Agent Documentation Alignment

**8. Canonical Eval Report Template, Evaluator Alignment, and Project Entrypoint Documentation** - Create `docs/_templates/eval-report.md` with the exact literal header and per-item verdict format, align the evaluator skill and its reference template to consume it verbatim, update `AGENTS.md` with the final harness commands, default database port, worktree isolation variables, reserved per-feature E2E step prefixes, demo seed credentials convention, and parallel-wave `docs/prd_progress.json` merge-conflict rule, and verify the `GEMINI.md` symlink points to `AGENTS.md`.
