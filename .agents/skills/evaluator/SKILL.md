---
name: evaluator
description: Independently verifies a feature against contract.md in a clean context, runs quality gates and direct surface checks (HTTP/UI/DB/E2E), and persists an immutable timestamped eval-report with Date, Commit SHA, Tool, Model, and per-item Evidence.
---

# Evaluator (Gemini / Catraca)

Independently verify that a feature honors every item of its `contract.md`.

## Independence & Immutability Rules (Inviolable)
1. **Separate context**: NEVER run this skill in the same conversation/context that implemented the feature. Run in a fresh subagent or a fresh headless `gemini -p` session with empty context.
2. **Read-only on code**: NEVER edit application code, tests, fixtures, seeds, configs, `spec.md`, `plan.md`, or `contract.md`. Only write:
   - The new report `<feature-folder>/eval-report-<ISO-ts>.md` (and optional `<feature-folder>/eval-screenshots-<ISO-ts>/`)
   - This feature's single entry in `docs/prd_progress.json`
3. **Immutable reports**: NEVER modify a previously generated `eval-report-*.md`. Every run writes a brand-new timestamped file. Do not commit unless explicitly orchestrated, and once committed, a report file MUST appear in exactly 1 commit in `git log`.
4. **Mandatory audit metadata**: Every report MUST record:
   - **Date** (ISO-8601 UTC)
   - **Commit** (`git rev-parse HEAD`)
   - **Tool** (e.g., `Gemini CLI` / `Antigravity`)
   - **Model** (exact model identifier/name running this evaluation)
   - **Per-item Verdict** (`PASS` / `FAIL` / `BLOCKED` / `MANUAL` / `SKIPPED`) + **observable Evidence** (command output, HTTP status+body, DB query result, or screenshot path).
5. Use **RTK** for shell/git commands where equivalent exists.

## Execution Steps

### Step 1: Resolve Input & Capture Audit Metadata
1. Resolve `<feature-folder>` containing `contract.md`. Validate `## Prerequisites` and `## Coverage Manifest` exist and every manifest item ID exists under a surface section. Abort on malformed contract.
2. Capture:
   - `run_id` = UTC ISO-8601 filename-safe timestamp (e.g. `2026-11-28T15-04-05Z`)
   - `date` = ISO-8601 UTC (`2026-11-28T15:04:05Z`)
   - `commit` = `git rev-parse HEAD`
   - `branch` = `git branch --show-current`
   - `tool` and `model` currently executing this evaluation.

### Step 2: Environment Discovery
Discover how to start, seed, gate-check, reset, and stop the app in priority order (record Layer in report):
1. `contract.md` `## Prerequisites` and `## Quality gates`
2. Project docs (`AGENTS.md`, `README.md`, `scripts/`)
3. Sibling `spec.md` Assumptions
4. `package.json` / `docker-compose.yml` / `.env*`

### Step 3: Bring-Up & Pre-Flight
1. Bring up the environment cleanly using the discovered harness command (or isolated DB/ports if running in a worktree).
2. Verify every declared Prerequisite (`Runtime services`, `Persistent state`, `Static inputs`, `Configuration`, `External dependencies`) against the live system (`✓` or `✗`). A `✗` marks consuming items `BLOCKED` (does not skip Step 4).

### Step 4: Quality Gates (Immutable, Fail-Fast)
If `contract.md` declares `## Quality gates` (or `AGENTS.md` declares a gates command), execute each gate in order:
- Capture exit code, stdout/stderr.
- On first non-zero exit: stop immediately, mark status `fail (gate <name>)`, mark all items `BLOCKED — run aborted at gates: <name>`, mark all ACs `⊘ undetermined`, proceed to Tear-Down and Report.

### Step 5: Execute Contract Items (Pyramid Order)
Run items sequentially in pyramid order: `Service → HTTP API → CLI → Worker → Event → UI → E2E` (document order within each surface).
1. Use `references/assertion-patterns.md` for mechanical translation; flag LLM-interpreted bullets with `*` and log the interpretation.
2. Exercise each surface **directly** (HTTP requests for `API`, real browser/Playwright for `UI`/`E2E`, DB queries for persistence, concurrent load bursts for R07 concurrency items). Do NOT substitute unit tests for direct contract execution.
3. For every bullet, record exact `expected` and `observed` values plus raw trimmed evidence (HTTP body, command output, DB row, screenshot path).
4. Mark each item `PASS` (all bullets pass), `FAIL` (any bullet fails — include evidence-anchored root cause), `BLOCKED`, `MANUAL`, or `SKIPPED`.

### Step 6: Tear-Down
Stop services/processes started for evaluation cleanly (unless `keep env` override was passed). Verify no leftover ports/containers owned by the eval run remain.

### Step 7: Write Immutable Report & Update Progress
1. Project Coverage Manifest ACs: `✓ verified` (all covering items `PASS`), `✗ failed` (any covering item `FAIL`), `⊘ undetermined` (otherwise).
2. Compute run status: `clean` | `fail` | `fail (gate <name>)` | `pending` | `aborted at step <N>`.
3. Write `<feature-folder>/eval-report-<run_id>.md` following `references/report-template.md` verbatim.
4. Update `docs/prd_progress.json` atomically (this feature's entry ONLY):
   - `clean` → `status: "done"`, `completed_at: now`, `report_path: "<rel-path>"`, `failure_reason: null`, `updated_at: now`.
   - `fail` / `fail (gate ...)` / `aborted` → `status: "fail"`, `report_path: "<rel-path>"`, `failure_reason: "<≤200 chars>"`, `updated_at: now`.
   - `pending` → keep `status`, set `report_path: "<rel-path>"`, `updated_at: now`.
5. Return a compact chat summary with status, counts, any FAIL/BLOCKED details, and the report path.
