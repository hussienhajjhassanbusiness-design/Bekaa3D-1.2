import { describe, expect, it } from "vitest";
import { bestUnit, durationRangeText, formatDuration, unitsFor } from "./durationUnits";

describe("duration units (walkthrough A3)", () => {
  it("offers minutes only when the range goes under an hour", () => {
    expect(unitsFor(300, 7_200)).toEqual(["minutes", "hours"]);
    expect(unitsFor(3_600, 604_800)).toEqual(["hours", "days"]);
    expect(unitsFor(0, 2_592_000)).toEqual(["minutes", "hours", "days"]);
  });

  it("shows a value in the largest unit it is a whole number of", () => {
    expect(bestUnit(172_800, ["hours", "days"])).toBe("days");
    expect(bestUnit(1_800, ["minutes", "hours"])).toBe("minutes");
    expect(bestUnit(90_000, ["hours", "days"])).toBe("hours");
    expect(bestUnit(null, ["hours", "days"])).toBe("hours");
  });

  it("writes durations and ranges in words", () => {
    expect(formatDuration(3_600)).toBe("1 hour");
    expect(formatDuration(604_800)).toBe("7 days");
    expect(formatDuration(300)).toBe("5 minutes");
    expect(durationRangeText(3_600, 604_800)).toBe("From 1 hour to 7 days.");
    expect(durationRangeText(0, 2_592_000)).toBe("Up to 30 days.");
  });
});
