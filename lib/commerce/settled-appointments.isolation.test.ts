import { describe, expect, it } from "vitest";
import {
  parseSettledAppointmentIds,
  settledSubset,
} from "./settled-appointments";

describe("settled appointment ids", () => {
  it("accepts and dedupes bounded appointment app_ids", () => {
    expect(parseSettledAppointmentIds(["apt-1", " apt-1 ", "apt-2"])).toEqual([
      "apt-1",
      "apt-2",
    ]);
  });

  it("rejects empty, oversized and non-string input", () => {
    expect(parseSettledAppointmentIds([])).toBeNull();
    expect(parseSettledAppointmentIds("apt-1")).toBeNull();
    expect(parseSettledAppointmentIds([42])).toBeNull();
    expect(
      parseSettledAppointmentIds(Array.from({ length: 501 }, (_, i) => `apt-${i}`)),
    ).toBeNull();
  });

  it("never returns appointments outside the requested set", () => {
    expect(settledSubset(["apt-1"], ["apt-1", "apt-other", "apt-1"])).toEqual([
      "apt-1",
    ]);
  });
});
