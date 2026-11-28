---
name: evaluator
description: Independently verifies a feature against contract.md in a clean context, runs quality gates and direct surface checks (HTTP/UI/DB/E2E), and persists an immutable timestamped eval-report with Date, Commit SHA, Tool, Model, and per-item Evidence.
---

# Evaluator (Gemini / Catraca)

Independently verify that a feature honors every item of its `contract.md`, following `docs/decisions/ADR-004-isolamento-do-avaliador-e-imutabilidade-dos-relatorios.md`.

## Independence & Immutability Rules (Inviolable)
1. **Separate empty context**: NEVER run this skill in the same conversation/context that implemented the feature. Run in a fresh subagent or a fresh headless `gemini -p` session (fallback: a brand-new manual Gemini CLI window, noted in the header).
2. **Strict input boundary (anti-contamination)**: Read ONLY `docs/PRD.md`, `<feature-folder>/contract.md`, `AGENTS.md`, and the repository codebase. Even though `plan.md` exists in the repo, **DO NOT read `plan.md`**, implementer conversation history, or implementer notes/comments, and explicitly record that attestation in the report's `**Isolation:**` header.
3. **Clean-commit precondition**: Verify `git status --porcelain` is empty before evaluating. Abort if the working tree is dirty — the evaluated `HEAD` must be a real, reproducible commit.
4. **Own clean environment**: Bring up the stack in a clean clone or separate worktree using the harness `up` command so no dirty DB state is inherited from the implementer.
5. **Write-restricted & immutable**: NEVER edit code, tests, fixtures, seeds, configs, `spec.md`, `plan.md`, or `contract.md`. Only write:
   - The new report `<feature-folder>/evals/eval-<ISO-ts>-<sha7>.md` (and optional `<feature-folder>/evals/screenshots-<ISO-ts>-<sha7>/`)
   - This feature's single entry in `docs/prd_progress.json`
   NEVER overwrite or modify a previously created report. The report must be committed **afterwards in its own separate commit** (never bundled with code/fix edits) so `git log` shows exactly 1 commit per report.
6. **Mandatory audit metadata & real executed evidence**:
   - Every report MUST include: **Date** (ISO-8601 UTC), **Commit** (`git rev-parse HEAD`), **Tool**, **Model**, and a verdict for **every item ID** declared in `contract.md`.
   - **No-evidence auto-fail rule**: Every item verdict MUST include real executed evidence (command output, HTTP status+body, DB query result, or screenshot path — never "read the code and it looks right"). **Any item without executed evidence is automatically `FAIL`.**
7. Use **RTK** for shell/git commands where equivalent exists.

## Execution Steps

### Step 1: Resolve Input, Clean-Tree Check & Audit Metadata
1. Verify `git status --porcelain` is empty (abort if dirty).
2. Resolve `<feature-folder>` containing `contract.md`. Validate `## Prerequisites` and `## Coverage Manifest` exist and every manifest item ID exists under a surface section. Abort on malformed contract.
3. Capture:
   - `run_id` = UTC ISO-8601 filename-safe timestamp (e.g. `2026-11-28T15-04-05Z`)
   - `date` = ISO-8601 UTC (`2026-11-28T15:04:05Z`)
   - `commit` = `git rev-parse HEAD`
   - `sha7` = `git rev-parse --short=7 HEAD`
   - `branch` = `git branch --show-current`
   - `tool` and `model` currently executing this evaluation.

### Step 2: Environment Discovery
Discover how to start, seed, gate-check, reset, and stop the app in priority order (record Layer in report — do NOT read `plan.md`):
1. `contract.md` `## Prerequisites` and `## Quality gates`
2. Project docs (`AGENTS.md`, `README.md`, `scripts/`)
3. `package.json` / `docker-compose.yml` / `.env*`

### Step 3: Bring-Up & Pre-Flight
1. Bring up the environment cleanly from a clean worktree/clone using the harness `up` command.
2. Verify every declared Prerequisite (`Runtime services`, `Persistent state`, `Static inputs`, `Configuration`, `External dependencies`) against the live system (`✓` or `✗`). A `✗` marks consuming items `BLOCKED` (does not skip Step 4).

### Step 4: Quality Gates (Immutable, Fail-Fast)
Execute each declared quality gate in order:
- Capture exit code, stdout/stderr.
- On first non-zero exit: stop immediately, mark status `fail (gate <name>)`, mark all items `BLOCKED — run aborted at gates: <name>`, mark all ACs `⊘ undetermined`, proceed to Tear-Down and Report.

### Step 5: Execute Contract Items (Pyramid Order)
Run items sequentially in pyramid order: `Service → HTTP API → CLI → Worker → Event → UI → E2E` (document order within each surface).
1. Use `references/assertion-patterns.md` for mechanical translation; flag LLM-interpreted bullets with `*` and log the interpretation.
2. Exercise each surface **directly** (HTTP requests for `API`, real browser/Playwright for `UI`/`E2E`, DB queries for persistence, real concurrent bursts for R07). Do NOT substitute unit tests or code reading for direct execution.
3. For every bullet, record exact `expected` and `observed` values plus raw trimmed executed evidence (HTTP body, command output, DB row, screenshot path). Any item lacking executed evidence is automatically marked `FAIL`.
4. Mark each item `PASS` (all bullets pass with executed evidence), `FAIL`, `BLOCKED`, `MANUAL`, or `SKIPPED`.

### Step 6: Tear-Down
Stop services/processes started for evaluation cleanly using the harness `down` command (unless `keep env` override was passed). Verify no leftover ports/containers owned by the eval run remain.

### Step 7: Write Immutable Report & Update Progress
1. Project Coverage Manifest ACs: `✓ verified` (all covering items `PASS`), `✗ failed` (any covering item `FAIL`), `⊘ undetermined` (otherwise).
2. Compute overall verdict: `clean` (100% of contract items are `PASS` and all quality gates passed) or `failed` (any gate failure, `FAIL`, or `BLOCKED` item).
3. Create `<feature-folder>/evals/` if needed and write `<feature-folder>/evals/eval-<run_id>-<sha7>.md` following **`docs/_templates/eval-report.md`** verbatim (literal header lines `**Date:**`, `**Commit:**`, `**Tool:**`, `**Model:**`, `**Isolation:**`, `**Overall:** clean|failed`, and per-item verdict headings `### <ITEM-ID> — PASS|FAIL|BLOCKED` verified mechanically by `scripts/check-guards.mjs`).
4. Update `docs/prd_progress.json` atomically (this feature's entry ONLY):
   - `clean` → `status: "done"`, `completed_at: now`, `report_path: "<feature-folder>/evals/eval-<run_id>-<sha7>.md"`, `failure_reason: null`, `updated_at: now`.
   - `failed` → `status: "fail"`, `report_path: "<feature-folder>/evals/eval-<run_id>-<sha7>.md"`, `failure_reason: "<≤200 chars>"`, `updated_at: now`.
5. Return a compact chat summary with overall verdict, counts, any FAIL/BLOCKED details, and the report path (reminding that the report must be committed in its own separate commit).
