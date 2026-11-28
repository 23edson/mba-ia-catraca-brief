import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAdr001WriteBoundary,
  checkAdr002DefaultMode,
  checkAdr004EvalIntegrity,
} from "./check-guards.mjs";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const guardCliPath = path.join(currentDir, "check-guards.mjs");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeRel(root: string, rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function gitIn(dir: string, args: string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=Catraca Test",
      "-c",
      "user.email=test@catraca.local",
      ...args,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function initTempGitRepo(): { dir: string; baseSha: string } {
  const dir = makeTempDir("catraca-guard-git-");
  gitIn(dir, ["init"]);
  writeRel(dir, "README.md", "# temp repo\n");
  writeRel(
    dir,
    "docs/F00-sample/contract.md",
    [
      "# Contract: Sample",
      "## CLI",
      "#### `CLI-SAMPLE-01` — sample check",
      "- given: ready",
      "- when: run",
      "- then:",
      "  - ok",
    ].join("\n"),
  );
  writeRel(
    dir,
    "docs/prd_progress.json",
    JSON.stringify(
      {
        schema_version: 1,
        prd_path: "docs/PRD.md",
        features: {
          F00: { status: "pending", report_path: null },
        },
      },
      null,
      2,
    ),
  );
  gitIn(dir, ["add", "."]);
  gitIn(dir, ["commit", "-m", "initial"]);
  const baseSha = gitIn(dir, ["rev-parse", "HEAD"]);
  return { dir, baseSha };
}

function makeReport(opts: {
  commit: string;
  overall?: string;
  verdictLine?: string;
  omitHeader?: string;
}): string {
  const lines = [
    "# Eval Report — F00 Sample",
    "",
    "**Date:** 2026-11-28T21:00:00Z",
    `**Commit:** ${opts.commit}`,
    "**Tool:** Gemini CLI",
    "**Model:** Gemini 4 Neon",
    "**Isolation:** fresh empty context; plan.md not read; clean env via up.sh",
    `**Overall:** ${opts.overall ?? "clean"}`,
    "",
    opts.verdictLine ?? "### CLI-SAMPLE-01 — PASS",
    "- evidence: exit 0",
  ];
  return lines
    .filter((line) => !opts.omitHeader || !line.startsWith(`**${opts.omitHeader}:**`))
    .join("\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ADR-001 write-boundary guard", () => {
  it("passes vacuously when domain/tickets does not exist", () => {
    const root = makeTempDir("catraca-adr001-vacuous-");
    writeRel(
      root,
      "apps/api/src/routes/health.ts",
      'export async function check(db: any) { return db.query("SELECT 1"); }',
    );
    expect(checkAdr001WriteBoundary(root)).toEqual({ ok: true, errors: [] });
  });

  it("ignores *.test.ts files containing INSERT INTO tickets", () => {
    const root = makeTempDir("catraca-adr001-testfile-");
    writeRel(
      root,
      "apps/api/src/routes/purchase.test.ts",
      'await pool.query("INSERT INTO tickets (id) VALUES ($1)", ["t1"]);',
    );
    expect(checkAdr001WriteBoundary(root)).toEqual({ ok: true, errors: [] });
  });

  it("fails on multiline SQL ticket write outside domain/tickets", () => {
    const root = makeTempDir("catraca-adr001-multiline-");
    writeRel(
      root,
      "apps/api/src/routes/bad.ts",
      "const q = `\n  INSERT INTO\n    tickets (id, event_id)\n  VALUES ($1, $2)\n`;",
    );
    const res = checkAdr001WriteBoundary(root);
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain("apps/api/src/routes/bad.ts");
  });

  it("fails on multiline UPDATE events setting capacity outside domain/tickets", () => {
    const root = makeTempDir("catraca-adr001-cap-");
    writeRel(
      root,
      "apps/api/src/routes/bad-cap.ts",
      "const q = `\n  UPDATE events\n  SET name = $1,\n      capacity = $2\n  WHERE id = $3\n`;",
    );
    const res = checkAdr001WriteBoundary(root);
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain("apps/api/src/routes/bad-cap.ts");
  });

  it("allows UPDATE events modifying non-capacity fields (F02 PATCH)", () => {
    const root = makeTempDir("catraca-adr001-f02-");
    writeRel(
      root,
      "apps/api/src/routes/events.ts",
      "const q = `UPDATE events SET name = $1, price_cents = $2, updated_at = now() WHERE id = $3 AND capacity >= 1`;",
    );
    expect(checkAdr001WriteBoundary(root)).toEqual({ ok: true, errors: [] });
  });

  it("allows SQL writes inside apps/api/src/domain/tickets/", () => {
    const root = makeTempDir("catraca-adr001-allowed-");
    writeRel(
      root,
      "apps/api/src/domain/tickets/reserve-seat.ts",
      'await client.query("INSERT INTO tickets (id) VALUES ($1)", [id]);',
    );
    writeRel(
      root,
      "apps/api/src/domain/tickets/update-capacity.ts",
      'await client.query("UPDATE events SET capacity = $1 WHERE id = $2", [cap, id]);',
    );
    expect(checkAdr001WriteBoundary(root)).toEqual({ ok: true, errors: [] });
  });
});

describe("ADR-002 default-mode guard", () => {
  it("passes when neither docker-compose.yml nor up.sh sets GATEWAY_FAST_MS", () => {
    const root = makeTempDir("catraca-adr002-ok-");
    writeRel(root, "docker-compose.yml", "services:\n  postgres:\n    image: postgres:17-alpine\n");
    writeRel(root, "scripts/up.sh", "#!/usr/bin/env bash\n# Never set GATEWAY_FAST_MS\necho ok\n");
    expect(checkAdr002DefaultMode(root)).toEqual({ ok: true, errors: [] });
  });

  it("fails when docker-compose.yml or up.sh sets GATEWAY_FAST_MS", () => {
    const root1 = makeTempDir("catraca-adr002-compose-");
    writeRel(
      root1,
      "docker-compose.yml",
      "services:\n  api:\n    environment:\n      GATEWAY_FAST_MS: 50\n",
    );
    const r1 = checkAdr002DefaultMode(root1);
    expect(r1.ok).toBe(false);
    expect(r1.errors[0]).toContain("docker-compose.yml");

    const root2 = makeTempDir("catraca-adr002-up-");
    writeRel(root2, "scripts/up.sh", "#!/usr/bin/env bash\nexport GATEWAY_FAST_MS=50\n");
    const r2 = checkAdr002DefaultMode(root2);
    expect(r2.ok).toBe(false);
    expect(r2.errors[0]).toContain("scripts/up.sh");
  });
});

describe("ADR-004 eval integrity guard", () => {
  it("passes vacuously when no tracked eval reports exist and no feature is done", () => {
    const { dir } = initTempGitRepo();
    expect(checkAdr004EvalIntegrity(dir)).toEqual({ ok: true, errors: [] });
  });

  it("passes on valid single-commit clean report covering all contract IDs", () => {
    const { dir, baseSha } = initTempGitRepo();
    const reportRel = `docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-${baseSha.slice(0, 7)}.md`;
    writeRel(dir, reportRel, makeReport({ commit: baseSha }));
    writeRel(
      dir,
      "docs/prd_progress.json",
      JSON.stringify({
        schema_version: 1,
        prd_path: "docs/PRD.md",
        features: { F00: { status: "done", report_path: reportRel } },
      }),
    );
    gitIn(dir, ["add", reportRel, "docs/prd_progress.json"]);
    gitIn(dir, ["commit", "-m", "eval(F00): clean report"]);

    expect(checkAdr004EvalIntegrity(dir)).toEqual({ ok: true, errors: [] });
  });

  it("fails if a tracked report is modified in a second commit", () => {
    const { dir, baseSha } = initTempGitRepo();
    const reportRel = `docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-${baseSha.slice(0, 7)}.md`;
    writeRel(dir, reportRel, makeReport({ commit: baseSha }));
    gitIn(dir, ["add", reportRel]);
    gitIn(dir, ["commit", "-m", "eval commit 1"]);

    writeRel(dir, reportRel, `${makeReport({ commit: baseSha })}\n# tampered\n`);
    gitIn(dir, ["add", reportRel]);
    gitIn(dir, ["commit", "-m", "tamper commit 2"]);

    const res = checkAdr004EvalIntegrity(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("exactly 1 git commit"))).toBe(true);
  });

  it("fails on invalid Commit SHA, missing header/Isolation/Overall, missing verdict, or done without Overall clean", () => {
    // 1. Invalid SHA
    const repoSha = initTempGitRepo();
    const rSha = "docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-deadbee.md";
    writeRel(repoSha.dir, rSha, makeReport({ commit: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" }));
    gitIn(repoSha.dir, ["add", rSha]);
    gitIn(repoSha.dir, ["commit", "-m", "bad sha"]);
    const resSha = checkAdr004EvalIntegrity(repoSha.dir);
    expect(resSha.ok).toBe(false);
    expect(resSha.errors.some((e) => e.includes("unknown Commit SHA"))).toBe(true);

    // 2. Missing Isolation header
    const repoIso = initTempGitRepo();
    const rIso = "docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-aaaaaaa.md";
    writeRel(repoIso.dir, rIso, makeReport({ commit: repoIso.baseSha, omitHeader: "Isolation" }));
    gitIn(repoIso.dir, ["add", rIso]);
    gitIn(repoIso.dir, ["commit", "-m", "missing isolation"]);
    const resIso = checkAdr004EvalIntegrity(repoIso.dir);
    expect(resIso.ok).toBe(false);
    expect(resIso.errors.some((e) => e.includes("**Isolation:**"))).toBe(true);

    // 3. Missing contract item verdict
    const repoItem = initTempGitRepo();
    const rItem = "docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-bbbbbbb.md";
    writeRel(repoItem.dir, rItem, makeReport({ commit: repoItem.baseSha, verdictLine: "### OTHER — PASS" }));
    gitIn(repoItem.dir, ["add", rItem]);
    gitIn(repoItem.dir, ["commit", "-m", "missing item"]);
    const resItem = checkAdr004EvalIntegrity(repoItem.dir);
    expect(resItem.ok).toBe(false);
    expect(resItem.errors.some((e) => e.includes("CLI-SAMPLE-01"))).toBe(true);

    // 4. done feature pointing to Overall: failed report
    const repoDone = initTempGitRepo();
    const rDone = "docs/F00-sample/evals/eval-2026-11-28T21-00-00Z-ccccccc.md";
    writeRel(
      repoDone.dir,
      rDone,
      makeReport({
        commit: repoDone.baseSha,
        overall: "failed",
        verdictLine: "### CLI-SAMPLE-01 — FAIL",
      }),
    );
    writeRel(
      repoDone.dir,
      "docs/prd_progress.json",
      JSON.stringify({
        schema_version: 1,
        prd_path: "docs/PRD.md",
        features: { F00: { status: "done", report_path: rDone } },
      }),
    );
    gitIn(repoDone.dir, ["add", rDone, "docs/prd_progress.json"]);
    gitIn(repoDone.dir, ["commit", "-m", "done with failed report"]);
    const resDone = checkAdr004EvalIntegrity(repoDone.dir);
    expect(resDone.ok).toBe(false);
    expect(resDone.errors.some((e) => e.includes("not Overall: clean"))).toBe(true);
  });
});

describe("check-guards CLI", () => {
  it("supports --root and --check flags", () => {
    const okRoot = makeTempDir("catraca-cli-ok-");
    writeRel(okRoot, "apps/api/src/routes/health.ts", "export default async function() {}");
    const stdout = execFileSync(
      process.execPath,
      [guardCliPath, "--root", okRoot, "--check", "adr001"],
      { encoding: "utf8" },
    );
    expect(stdout).toContain("Guards passed");

    const badRoot = makeTempDir("catraca-cli-bad-");
    writeRel(
      badRoot,
      "apps/api/src/routes/leak.ts",
      'await db.query("DELETE FROM tickets WHERE id = $1", [id]);',
    );
    expect(() =>
      execFileSync(process.execPath, [guardCliPath, "--root", badRoot, "--check", "adr001"], {
        stdio: "pipe",
      }),
    ).toThrow();
  });
});
