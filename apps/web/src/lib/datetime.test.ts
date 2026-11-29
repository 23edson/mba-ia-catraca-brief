import { describe, expect, it } from "vitest";
import { isoToLocalInput, localInputToIso } from "./datetime";

describe("datetime", () => {
  it("converts datetime-local values to ISO with Z", () => {
    for (const v of ["2027-03-10T22:00", "2027-03-10T22:00:30"]) {
      const iso = localInputToIso(v);
      expect(iso).toBe(new Date(v).toISOString());
      expect(iso?.endsWith("Z")).toBe(true);
    }
  });
  it("rejects empty or malformed values", () => {
    for (const v of ["", "amanhã", "2027-13-40T99:99", "2027-03-10"])
      expect(localInputToIso(v)).toBeNull();
  });
  it("round-trips for the edit form", () => {
    const v = "2027-03-10T22:00";
    expect(isoToLocalInput(localInputToIso(v) as string)).toBe(v);
  });
});
