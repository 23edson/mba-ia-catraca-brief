---
name: implement-feature
description: Implements a feature phase-by-phase from spec.md, plan.md, and contract.md using RTK + Ponytail, commits one commit per phase, produces contract Prerequisites, and updates docs/prd_progress.json.
---

# Implement Feature (Gemini / Catraca)

Autonomously implement a single feature from its `spec.md`, `plan.md`, and `contract.md` triple on the **current branch** (never create or switch branches). This skill **does not** issue canonical contract verdicts — that belongs exclusively to an isolated `evaluator` run.

## Mandatory Customizations
- **RTK**: use `rtk` first for terminal and git commands whenever an RTK equivalent exists.
- **Ponytail**: write the smallest complete implementation that satisfies every contract item and spec requirement. No speculative abstractions, no unused code, no over-engineering. Never cut input validation, concurrency safety (R07), access isolation (R13), or error handling.

## Execution Steps

### Step 1: Resolve Input & Pre-flight
1. Resolve the feature folder (`docs/F<ID>-<slug>/`) and verify all three files exist: `spec.md`, `plan.md`, `contract.md`. Abort if any is missing.
2. Locate `docs/PRD.md` and verify every upstream dependency of this feature (PRD Section 8) is already implemented in the current branch. Abort if any dependency is missing.
3. Verify `contract.md` has non-empty `## Prerequisites` and `## Coverage Manifest`.
4. Read `AGENTS.md` and all accepted ADRs in `docs/decisions/ADR-*.md` (`Status: Aceito`) for project rules, binding architectural boundaries (e.g., write-module boundaries, lock order, auth hooks), harness commands, and gates.

### Step 2: Load Context & Update Progress (Write 1)
1. Read `spec.md`, `plan.md`, and `contract.md` in full. Do not eagerly sweep unrelated codebase files.
2. **Tie-break rule**:
   - `contract.md` items win on **externally observable behavior** (HTTP codes, JSON shapes, error codes, UI labels, DB side-effects).
   - `spec.md` wins on **internal structure** (file paths, modules, schema naming).
   - Log any tie-break under `Deviations`.
3. Update `docs/prd_progress.json` atomically (`.tmp` + rename), touching **only** this feature's entry:
   - `status: "implementing"`, `started_at: now` (if null), `updated_at: now`, `failure_reason: null`, `report_path: null`, `completed_at: null`.

### Step 3: Execute Plan Phases
For each stage/phase in `plan.md`:
1. **Skip if already committed**: check recent `rtk git log -n 20 --oneline`; skip phases whose commit already exists on this branch.
2. **Implement**: write code + tests + author-time contract prerequisites (`Persistent state` seeds, `Static inputs` fixtures, `Configuration` defaults) naturally in the phase that owns them.
3. **Validate** (hard-fail retry limit: 3): run project lint, typecheck, gates, and tests discovered from `AGENTS.md` / `package.json`. Exercise runtime surfaces (HTTP endpoints, migrations, UI in real browser/headless check if UI/E2E items exist).
4. **Commit**: stage **only** files touched by this phase (never `git add -A` or `git add .`) and commit with `feat(F<ID>): <phase name>`.

### Step 4: Final Verification (Mandatory)
1. Run the **full** project gate & test command (not just touched files) to catch regressions.
2. Walk `spec.md` Component Overview: confirm every listed file/export exists.
3. Walk `contract.md` Prerequisites (`Persistent state`, `Static inputs`, `Configuration`): verify author-time artifacts exist; remediate missing ones in a separate `chore(F<ID>): produce contract prerequisite — <handle>` commit if needed.
4. Smoke-check runtime surfaces (and browser check for `UI-*`/`E2E-*` surfaces).
5. Project preliminary readiness (`~ ready` or `✗ blocked` — **never** `✓`) over `contract.md`'s Coverage Manifest.

### Step 5: Update Progress (Write 3) & Report
1. Update `docs/prd_progress.json` atomically (this feature only):
   - If aborted at a phase: `status: "fail"`, `failure_reason: "<≤200 chars>"`, `updated_at: now`.
   - Otherwise: `status: "implemented"`, `updated_at: now` (never `"done"` — only `evaluator` sets `"done"`).
2. Output a concise report listing: Status, Phases committed, Branch, Preliminary AC Readiness (`~` / `✗`, clearly noting canonical verification belongs to `evaluator`), Prerequisites readiness, Deviations, Regressions/Soft-fails, and what was not checked / residual risks (Ponytail).
