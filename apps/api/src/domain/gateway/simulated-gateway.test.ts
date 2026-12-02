import { describe, expect, it } from "vitest";
import { scheduleGateway } from "./simulated-gateway.js";

describe("domain/gateway/simulated-gateway", () => {
  it("maps card endings to outcomes and bounded default delays", () => {
    const defaultEnv: NodeJS.ProcessEnv = {};
    for (let i = 0; i < 20; i += 1) {
      const approvedFast = scheduleGateway("0001", defaultEnv);
      expect(approvedFast.outcome).toBe("confirmed");
      expect(approvedFast.delayMs).toBeGreaterThanOrEqual(2_000);
      expect(approvedFast.delayMs).toBeLessThanOrEqual(4_000);

      for (const ending of ["0002", "9876", "0000"]) {
        const declinedFast = scheduleGateway(ending, defaultEnv);
        expect(declinedFast.outcome).toBe("declined");
        expect(declinedFast.delayMs).toBeGreaterThanOrEqual(2_000);
        expect(declinedFast.delayMs).toBeLessThanOrEqual(4_000);
      }

      const approvedSlow = scheduleGateway("0003", defaultEnv);
      expect(approvedSlow.outcome).toBe("confirmed");
      expect(approvedSlow.delayMs).toBeGreaterThanOrEqual(30_000);
      expect(approvedSlow.delayMs).toBeLessThanOrEqual(39_000);

      const declinedSlow = scheduleGateway("0004", defaultEnv);
      expect(declinedSlow.outcome).toBe("declined");
      expect(declinedSlow.delayMs).toBeGreaterThanOrEqual(30_000);
      expect(declinedSlow.delayMs).toBeLessThanOrEqual(39_000);
    }
  });

  it("applies GATEWAY_FAST_MS override across all endings", () => {
    const fastEnv: NodeJS.ProcessEnv = { GATEWAY_FAST_MS: "25" };
    expect(scheduleGateway("0001", fastEnv)).toEqual({ outcome: "confirmed", delayMs: 25 });
    expect(scheduleGateway("0002", fastEnv)).toEqual({ outcome: "declined", delayMs: 25 });
    expect(scheduleGateway("0003", fastEnv)).toEqual({ outcome: "confirmed", delayMs: 25 });
    expect(scheduleGateway("0004", fastEnv)).toEqual({ outcome: "declined", delayMs: 25 });
    expect(scheduleGateway("9876", fastEnv)).toEqual({ outcome: "declined", delayMs: 25 });
  });

  it("rejects non-4-digit endings", () => {
    expect(() => scheduleGateway("001", {})).toThrow(RangeError);
    expect(() => scheduleGateway("00001", {})).toThrow(RangeError);
    expect(() => scheduleGateway("000a", {})).toThrow(RangeError);
  });
});
