---
name: prd-writer
description: Generate a complete 9-section PRD with Feature IDs (F01+), Consumes/Provides, topological Dependency Graph, Execution Waves, R01-R13 traceability, Cross-Feature Integration criteria, and atomic docs/prd_progress.json.
---

# PRD Writer (Gemini / Catraca)

Generate a complete, unambiguous PRD and its machine-readable tracking file (`prd_progress.json`) from a product brief (e.g., `descricao.md`) and user clarifications. Honor **Ponytail** (no speculative scope or bloat) and **RTK** for terminal commands.

## Output Targets
- Default PRD path: `docs/PRD.md` (or path provided by caller).
- Default progress path: `docs/prd_progress.json`.

## Process (5 Phases)

### Phase 1: Initial Understanding
1. Read the brief (`descricao.md` or user-supplied input), `AGENTS.md`, and **all accepted ADRs in `docs/decisions/ADR-*.md`** (`Status: Aceito`) as **binding constraints** (they dictate architectural boundaries, concurrency/locking ownership, async gateway behavior, auth/port boundaries, and evaluation rules that MUST be respected when slicing features, `Consumes`/`Provides`, waves, and acceptance criteria).
2. Summarize the product, actors, rules (`R01`–`R13`), fixed contracts (e.g., Partner API & simulated payment gateway), binding ADR constraints, and repository state in one short paragraph.

### Phase 2: Clarification Interview
Clarify open product/decomposition decisions **one question at a time** (feature boundaries, stack constraints, parallel wave split, out-of-scope boundaries). Skip questions already answered by `descricao.md`. Confirm the proposed feature breakdown and waves before writing.

### Phase 3: PRD Construction (Exactly 9 Sections)
Start directly with `# <Product Name>` (no metadata/date/version header). Use sequential zero-padded IDs (`F01`, `F02`, ...) in Sections 5, 6, 8, and 9 only.

1. **Executive Summary** — what, for whom, core value, high-level flow.
2. **Problem and Opportunity** — key failure modes (especially cross-feature integration breaks, overselling under concurrency, stale cancellation states) mapped to how the product prevents them.
3. **Target Audience** — distinct user profiles (Visitor, Participant, Organizer, External Partner) and behavioral profile.
4. **Objectives** — 3–5 concrete product objectives paired with measurable success metrics.
5. **User Stories** — grouped by Feature ID (`### F01. <Name>`). Use user stories for UI flows and system stories (`As the system...`) for async/API mechanics.
6. **Functionalities** — for each feature (`F01`..`FNN`, **minimum 5 features**), include in order (omitting inapplicable optional blocks):
   - **Consumes** (omit if none): functional data consumed from upstream features (`FXX: <business objects & fields>`).
   - **Provides** (omit if none): functional data exposed to downstream features (`<objects> (used by FYY, FZZ)`).
   - **Core Scope** / **Full Scope additions** (only if mixed priorities).
   - **Capabilities**: concrete numbers, limits, exact status values, exact error codes/messages, and explicit rule IDs (`R01`–`R13`).
   - **Experience**: concrete user/API flows, states, and exact UI messages.
   - **Error Handling** (for critical features: auth, payments, state mutations, concurrency, cancellation): 3–5 failure scenarios with exact expected behavior.
7. **Out of Scope** — grouped negative constraints matching the brief (no deploy, no real gateway/email, no visual design scoring, no organizer self-signup, no multi-ticket cart/seat map/refund by buyer, no real-time push).
8. **Dependency Graph**:
   - **Part 1: Dependency Table** (`| # | Feature | Priority | Dependencies |`), strictly **topological order** (no forward references; `Dependencies` is a superset of `Consumes`; AND semantics; tie-break by lower ID).
   - **Part 2: Foundation Features** (when greenfield scaffolding exists — listed in topological order).
   - **Part 3: Execution Waves** — computed mechanically: Wave 1 = `Dependencies: None`, `wave(F) = max(wave(dep)) + 1`. Order within wave by Priority ascending, then ID. **Must include at least one wave with ≥2 parallelizable non-foundation features.** Include the Foundation serialization note when Part 2 is present.
   - **Part 4: Priority levels** (`1 = Essential`, `2 = Important`, `3 = Desirable`).
   - **Part 5: Mermaid Diagram** (`graph TD`, edges `Provider --> Consumer` matching the table exactly; quote labels containing special chars).
9. **Acceptance Criteria**:
   - Per-feature verifiable criteria (success + failure) citing rule IDs (`R01`–`R13`) so **every rule from R01 to R13 appears in at least one criterion**.
   - **Cross-Feature Integration** block at the end: **every dependency edge in Section 8's graph has at least one cross-feature criterion** proving what the provider produces arrives and works in the consumer.

### Phase 4: Internal Validation (up to 3 self-correction loops)
Before saving, verify every item:
- [ ] At least 5 features (`F01`..`FNN`), each present in Sections 5, 6, 8, and 9.
- [ ] Every rule `R01` through `R13` is explicitly cited in at least one criterion in Section 9.
- [ ] Every dependency edge in Section 8 has at least one Cross-Feature Integration criterion in Section 9.
- [ ] Every `Consumes` reference is in `Dependencies` and matched by a corresponding `Provides` entry.
- [ ] Dependency table is a topological DAG matching Mermaid edges 1:1.
- [ ] Waves are mechanically correct and at least one non-foundation wave has ≥2 features for parallel delivery.
- [ ] Section 7 (Out of Scope) has no contradiction with Section 6.
- [ ] All accepted ADRs in `docs/decisions/ADR-*.md` were read and respected (no feature boundary, wave split, capability, or acceptance criterion contradicts an accepted ADR).
- [ ] Exactly 9 sections, starting with H1 title.

### Phase 5: Save PRD & Atomic `prd_progress.json`
1. Write `{PRD_PATH}` and read it back to confirm Section 1..9 integrity.
2. Build `{PROGRESS_PATH}` using schema version `1`:
```json
{
  "schema_version": 1,
  "prd_path": "docs/PRD.md",
  "generated_at": "<RFC3339-UTC>",
  "features": {
    "F01": {
      "name": "<Feature Name>",
      "priority": 1,
      "wave": 1,
      "dependencies": [],
      "status": "pending",
      "cycles": 0,
      "failure_reason": null,
      "report_path": null,
      "started_at": null,
      "updated_at": "<RFC3339-UTC>",
      "completed_at": null
    }
  }
}
```
3. If `{PROGRESS_PATH}` already exists, preserve runtime fields (`status`, `cycles`, `failure_reason`, `report_path`, `started_at`, `completed_at`) for retained non-removed features, mark vanished IDs as `removed` (never delete), and never downgrade `schema_version > 1`.
4. Write atomically via `.tmp` + rename and verify valid JSON. Report both paths.
