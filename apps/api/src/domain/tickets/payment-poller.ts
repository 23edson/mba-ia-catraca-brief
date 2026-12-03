import type pg from "pg";
import type { GatewayOutcome } from "../gateway/simulated-gateway.js";

export interface PaymentPollerLogger {
  error: (err: unknown, msg?: string) => void;
}

export interface PaymentPollerOptions {
  pool: pg.Pool;
  pollMs?: number;
  logger?: PaymentPollerLogger;
  env?: NodeJS.ProcessEnv;
}

export interface PaymentPollerHandle {
  stop: () => Promise<void>;
}

interface ClaimedJobRow {
  id: string;
  ticket_id: string;
  outcome: GatewayOutcome;
}

export async function processDuePaymentJobs(
  pool: pg.Pool,
  limit = 10,
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // ADR-002: global lock order payment_jobs -> tickets; SKIP LOCKED prevents multi-instance races.
    const jobsRes = await client.query<ClaimedJobRow>(
      `SELECT id, ticket_id, outcome
       FROM payment_jobs
       WHERE run_at <= now() AND done_at IS NULL
       ORDER BY run_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT $1`,
      [limit],
    );

    // Sort by bytewise ticket_id ASC (matching COLLATE "C" in cancelEvent) to prevent row-lock inversions.
    const orderedJobs = [...jobsRes.rows].sort((a, b) =>
      a.ticket_id < b.ticket_id ? -1 : a.ticket_id > b.ticket_id ? 1 : 0,
    );

    for (const job of orderedJobs) {
      // R11: only transition pending tickets; late responses never overwrite cancelled/refunded.
      await client.query(
        `UPDATE tickets
         SET status = $2, updated_at = now()
         WHERE id = $1 AND status = 'pending'`,
        [job.ticket_id, job.outcome],
      );

      // ADR-002: unconditionally mark done_at even when 0 ticket rows were updated.
      await client.query(
        "UPDATE payment_jobs SET done_at = now() WHERE id = $1",
        [job.id],
      );
    }

    await client.query("COMMIT");
    return jobsRes.rows.length;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function resolvePollMs(
  explicitPollMs?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (explicitPollMs !== undefined && Number.isFinite(explicitPollMs) && explicitPollMs > 0) {
    return explicitPollMs;
  }
  const raw = env.GATEWAY_POLL_MS?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 100;
}

export function startPaymentPoller(
  options: PaymentPollerOptions,
): PaymentPollerHandle {
  const pollMs = resolvePollMs(options.pollMs, options.env);
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      runCycle();
    }, pollMs);
    timer.unref?.();
  };

  const runCycle = () => {
    if (stopped) return;
    inFlight = (async () => {
      try {
        await processDuePaymentJobs(options.pool);
      } catch (err) {
        options.logger?.error(err, "Payment poller cycle failed");
      } finally {
        inFlight = null;
        scheduleNext();
      }
    })();
  };

  scheduleNext();

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inFlight) {
        await inFlight;
      }
    },
  };
}
