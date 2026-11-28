#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_TICKET_DOMAIN_FILES = new Set([
  "reserve-seat.ts",
  "update-capacity.ts",
  "payment-poller.ts",
  "cancel-event.ts",
  "check-in.ts",
  "index.ts",
  "reserve-seat.js",
  "update-capacity.js",
  "payment-poller.js",
  "cancel-event.js",
  "check-in.js",
  "index.js",
]);

const VALID_PROGRESS_STATUSES = new Set([
  "pending",
  "implementing",
  "implemented",
  "done",
  "fail",
]);

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function isTestOrDeclFile(relPosix) {
  return /\.(test|spec)\.(ts|js|tsx|jsx)$/.test(relPosix) || /\.d\.ts$/.test(relPosix);
}

/**
 * ADR-001: Directory-based write-boundary guard.
 * Scans apps/api/src/** excluding domain/tickets/**, test files, and migrations/.
 */
export function checkAdr001WriteBoundary(rootDir) {
  const errors = [];
  const apiSrcDir = path.join(rootDir, "apps", "api", "src");
  if (!fs.existsSync(apiSrcDir)) {
    return { ok: true, errors };
  }

  const forbiddenPatterns = [
    {
      label: "INSERT INTO tickets",
      regex: /\bINSERT\s+INTO\s+(?:public\.)?tickets\b/i,
    },
    {
      label: "UPDATE tickets",
      regex: /\bUPDATE\s+(?:public\.)?tickets\b/i,
    },
    {
      label: "DELETE FROM tickets",
      regex: /\bDELETE\s+FROM\s+(?:public\.)?tickets\b/i,
    },
    {
      label: "UPDATE events SET ... capacity =",
      regex: /\bUPDATE\s+(?:public\.)?events\s+SET\b(?:(?!\bWHERE\b|;).)*?\bcapacity\s*=/i,
    },
  ];

  const domainTicketsDir = path.join(apiSrcDir, "domain", "tickets");
  if (fs.existsSync(domainTicketsDir)) {
    for (const file of walkFiles(domainTicketsDir)) {
      const relPosix = toPosix(path.relative(rootDir, file));
      if (!/\.(ts|js)$/.test(relPosix) || isTestOrDeclFile(relPosix)) continue;
      const base = path.basename(file);
      if (!ALLOWED_TICKET_DOMAIN_FILES.has(base)) {
        errors.push(
          `[ADR-001] Unexpected file inside apps/api/src/domain/tickets/: ${relPosix}`,
        );
      }
    }
  }

  for (const file of walkFiles(apiSrcDir)) {
    const relPosix = toPosix(path.relative(rootDir, file));
    if (!/\.(ts|js)$/.test(relPosix)) continue;
    if (isTestOrDeclFile(relPosix)) continue;
    if (relPosix.startsWith("apps/api/src/domain/tickets/")) continue;

    const normalized = fs.readFileSync(file, "utf8").replace(/\s+/g, " ");
    for (const { label, regex } of forbiddenPatterns) {
      if (regex.test(normalized)) {
        errors.push(
          `[ADR-001] Forbidden SQL (${label}) outside apps/api/src/domain/tickets/: ${relPosix}`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * ADR-002: Default-mode guard.
 * Fails if docker-compose.yml or scripts/up.sh sets GATEWAY_FAST_MS or payment delay overrides.
 */
export function checkAdr002DefaultMode(rootDir) {
  const errors = [];
  const targets = ["docker-compose.yml", path.join("scripts", "up.sh")];
  const forbidden = /\b(GATEWAY_FAST_MS|GATEWAY_POLL_MS|GATEWAY_DELAY_MS)\b/;

  for (const rel of targets) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = trimmed.match(forbidden);
      if (match) {
        errors.push(
          `[ADR-002] Default startup file ${toPosix(rel)}:${i + 1} must not set ${match[1]}`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function runGit(rootDir, args) {
  return execFileSync("git", ["-C", rootDir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseReport(content) {
  const dateMatch = content.match(/^\*\*Date:\*\*\s*(.+)$/m);
  const commitMatch = content.match(/^\*\*Commit:\*\*\s*`?([0-9a-fA-F]{7,40})`?\s*$/m);
  const toolMatch = content.match(/^\*\*Tool:\*\*\s*(.+)$/m);
  const modelMatch = content.match(/^\*\*Model:\*\*\s*(.+)$/m);
  const isolationMatch = content.match(/^\*\*Isolation:\*\*\s*(.+)$/m);
  const overallMatch = content.match(/^\*\*Overall:\*\*\s*`?(clean|failed)`?\s*$/m);

  const verdicts = new Map();
  const verdictRegex = /^###\s+`?([A-Z0-9-]+)`?\s+—\s+(PASS|FAIL|BLOCKED|MANUAL|SKIPPED)\b/gm;
  for (const m of content.matchAll(verdictRegex)) {
    verdicts.set(m[1], m[2]);
  }

  return {
    date: dateMatch?.[1]?.trim() || null,
    commit: commitMatch?.[1]?.trim() || null,
    tool: toolMatch?.[1]?.trim() || null,
    model: modelMatch?.[1]?.trim() || null,
    isolation: isolationMatch?.[1]?.trim() || null,
    overall: overallMatch?.[1]?.trim() || null,
    verdicts,
  };
}

function extractContractItemIds(contractContent) {
  const ids = [];
  const regex = /^#{4,5}\s+`([A-Z0-9-]+)`\s+—/gm;
  for (const m of contractContent.matchAll(regex)) {
    ids.push(m[1]);
  }
  return ids;
}

/**
 * ADR-004: Mechanical eval report and prd_progress.json integrity guard.
 */
export function checkAdr004EvalIntegrity(rootDir) {
  const errors = [];

  let trackedReports = [];
  try {
    const out = runGit(rootDir, ["ls-files", "docs/*/evals/eval-*.md"]).trim();
    trackedReports = out ? out.split(/\r?\n/).filter(Boolean) : [];
  } catch {
    // Not a git repo or no tracked files; continue to progress check if present.
    trackedReports = [];
  }

  for (const relReport of trackedReports) {
    // 1. Immutability: exactly 1 commit per tracked report
    try {
      const logOut = runGit(rootDir, ["log", "--format=%h", "--", relReport]).trim();
      const commits = logOut ? logOut.split(/\r?\n/).filter(Boolean) : [];
      if (commits.length !== 1) {
        errors.push(
          `[ADR-004] Report ${relReport} must have exactly 1 git commit (found ${commits.length})`,
        );
      }
    } catch (err) {
      errors.push(`[ADR-004] Unable to inspect git log for ${relReport}: ${err.message}`);
    }

    const absReport = path.join(rootDir, relReport);
    if (!fs.existsSync(absReport)) {
      errors.push(`[ADR-004] Tracked report missing on disk: ${relReport}`);
      continue;
    }

    const parsed = parseReport(fs.readFileSync(absReport, "utf8"));

    // 2. Required headers + Isolation + Overall
    for (const [key, value] of [
      ["Date", parsed.date],
      ["Commit", parsed.commit],
      ["Tool", parsed.tool],
      ["Model", parsed.model],
      ["Isolation", parsed.isolation],
      ["Overall", parsed.overall],
    ]) {
      if (!value) {
        errors.push(`[ADR-004] Report ${relReport} is missing valid **${key}:** header`);
      }
    }

    // 3. Valid commit SHA in git
    if (parsed.commit) {
      try {
        runGit(rootDir, ["cat-file", "-e", `${parsed.commit}^{commit}`]);
      } catch {
        errors.push(
          `[ADR-004] Report ${relReport} references unknown Commit SHA: ${parsed.commit}`,
        );
      }
    }

    // 4. Contract item ID coverage
    const featureDir = path.dirname(path.dirname(absReport));
    const contractPath = path.join(featureDir, "contract.md");
    if (!fs.existsSync(contractPath)) {
      errors.push(`[ADR-004] Sibling contract.md not found for report ${relReport}`);
    } else {
      const contractIds = extractContractItemIds(fs.readFileSync(contractPath, "utf8"));
      for (const id of contractIds) {
        if (!parsed.verdicts.has(id)) {
          errors.push(
            `[ADR-004] Report ${relReport} is missing verdict heading (### ${id} — PASS|FAIL|BLOCKED)`,
          );
        }
      }
      if (parsed.overall === "clean") {
        for (const [id, verdict] of parsed.verdicts.entries()) {
          if (verdict !== "PASS") {
            errors.push(
              `[ADR-004] Report ${relReport} has Overall: clean but item ${id} is ${verdict}`,
            );
          }
        }
      }
    }
  }

  // 5. prd_progress.json consistency (done -> existing report with Overall: clean)
  const progressPath = path.join(rootDir, "docs", "prd_progress.json");
  if (fs.existsSync(progressPath)) {
    let progress;
    try {
      progress = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    } catch (err) {
      errors.push(`[ADR-004] Invalid JSON in docs/prd_progress.json: ${err.message}`);
      return { ok: false, errors };
    }

    if (!progress || typeof progress.features !== "object" || progress.features === null) {
      errors.push("[ADR-004] docs/prd_progress.json missing top-level features object");
      return { ok: false, errors };
    }

    for (const [featureId, entry] of Object.entries(progress.features)) {
      if (!entry || !VALID_PROGRESS_STATUSES.has(entry.status)) {
        errors.push(
          `[ADR-004] Invalid status for ${featureId} in docs/prd_progress.json: ${String(entry?.status)}`,
        );
        continue;
      }

      if (entry.status === "done") {
        if (!entry.report_path || typeof entry.report_path !== "string") {
          errors.push(
            `[ADR-004] Feature ${featureId} is marked done without report_path in docs/prd_progress.json`,
          );
          continue;
        }
        const reportFull = path.join(rootDir, entry.report_path);
        if (!fs.existsSync(reportFull)) {
          errors.push(
            `[ADR-004] Feature ${featureId} is done but report_path does not exist: ${entry.report_path}`,
          );
          continue;
        }
        const parsed = parseReport(fs.readFileSync(reportFull, "utf8"));
        if (parsed.overall !== "clean") {
          errors.push(
            `[ADR-004] Feature ${featureId} is done but report ${entry.report_path} is not Overall: clean (found: ${String(parsed.overall)})`,
          );
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function runGuards({ rootDir = process.cwd(), check = "all" } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const errors = [];

  if (check === "all" || check === "adr001") {
    errors.push(...checkAdr001WriteBoundary(resolvedRoot).errors);
  }
  if (check === "all" || check === "adr002") {
    errors.push(...checkAdr002DefaultMode(resolvedRoot).errors);
  }
  if (check === "all" || check === "adr004") {
    errors.push(...checkAdr004EvalIntegrity(resolvedRoot).errors);
  }

  if (!["all", "adr001", "adr002", "adr004"].includes(check)) {
    errors.push(`Unknown --check value: ${check} (expected adr001|adr002|adr004|all)`);
  }

  return { ok: errors.length === 0, errors };
}

function parseCliArgs(argv) {
  let rootDir = process.cwd();
  let check = "all";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root" && argv[i + 1]) {
      rootDir = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--check" && argv[i + 1]) {
      check = argv[i + 1];
      i += 1;
    }
  }
  return { rootDir, check };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = runGuards(opts);
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(err);
    }
    process.exit(1);
  }
  console.log(`Guards passed (${opts.check}) for ${path.resolve(opts.rootDir)}`);
}
