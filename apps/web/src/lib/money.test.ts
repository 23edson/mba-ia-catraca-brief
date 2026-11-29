import { describe, expect, it } from "vitest";
import { formatBrl, parseBrlToCents } from "./money";

describe("money", () => {
  it("parses valid BRL strings", () => {
    expect(
      ["49,90", "49.9", "50", "0,01", "19.99"].map(parseBrlToCents),
    ).toEqual([4990, 4990, 5000, 1, 1999]);
  });
  it("rejects invalid strings", () => {
    for (const v of ["", "abc", "1,234", "-5", "0", "0,00"])
      expect(parseBrlToCents(v)).toBeNull();
  });
  it("formats cents", () => {
    expect(formatBrl(4990).replace(/\u00a0/g, " ")).toBe("R$ 49,90");
  });
});
