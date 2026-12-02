import crypto from "node:crypto";

export type GatewayOutcome = "confirmed" | "declined";

export interface GatewaySchedule {
  outcome: GatewayOutcome;
  delayMs: number;
}

const LAST4_RE = /^\d{4}$/;

// ADR-002: fast range 2.0-4.0s keeps p100 < 5s; slow range 30.0-39.0s stays inside 30-40s.
export function scheduleGateway(
  cardLast4: string,
  env: NodeJS.ProcessEnv = process.env,
): GatewaySchedule {
  if (!LAST4_RE.test(cardLast4)) {
    throw new RangeError("cardLast4 must be exactly 4 ASCII digits");
  }

  const outcome: GatewayOutcome =
    cardLast4 === "0001" || cardLast4 === "0003" ? "confirmed" : "declined";

  const fastOverride = env.GATEWAY_FAST_MS?.trim();
  if (fastOverride !== undefined && fastOverride !== "") {
    const parsed = Number(fastOverride);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return { outcome, delayMs: parsed };
    }
  }

  const isSlow = cardLast4 === "0003" || cardLast4 === "0004";
  const delayMs = isSlow
    ? crypto.randomInt(30_000, 39_001)
    : crypto.randomInt(2_000, 4_001);

  return { outcome, delayMs };
}
