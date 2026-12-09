import { plural } from "@/lib/shared/plural";

// Duration settings are stored in seconds; the administrator sees and
// types them in minutes, hours or days (walkthrough A3).
export type DurationUnit = "minutes" | "hours" | "days";

export const UNIT_SECONDS: Readonly<Record<DurationUnit, number>> = { minutes: 60, hours: 3_600, days: 86_400 };

const SINGULAR: Readonly<Record<DurationUnit, string>> = { minutes: "minute", hours: "hour", days: "day" };

// Hours and days always; minutes only when the range allows under an hour.
export function unitsFor(min: number | undefined, max: number | undefined): DurationUnit[] {
  const units: DurationUnit[] = [];
  if (min !== undefined && min < UNIT_SECONDS.hours) units.push("minutes");
  if (max === undefined || max >= UNIT_SECONDS.hours) units.push("hours");
  if (max === undefined || max >= UNIT_SECONDS.days) units.push("days");
  return units.length > 0 ? units : ["minutes"];
}

// The largest offered unit the value is a whole number of.
export function bestUnit(seconds: number | null, units: readonly DurationUnit[]): DurationUnit {
  const smallest = units[0] ?? "minutes";
  if (seconds === null || seconds === 0) return units.includes("hours") ? "hours" : smallest;
  return [...units].reverse().find((unit) => seconds % UNIT_SECONDS[unit] === 0) ?? smallest;
}

export function formatDuration(seconds: number): string {
  if (seconds === 0) return "no time";
  const unit = (["days", "hours", "minutes"] as const).find((u) => seconds % UNIT_SECONDS[u] === 0);
  if (unit) return plural(seconds / UNIT_SECONDS[unit], SINGULAR[unit], unit);
  return plural(seconds, "second");
}

export function durationRangeText(min: number | undefined, max: number | undefined): string | undefined {
  if (min === undefined || max === undefined) return undefined;
  if (min === 0) return `Up to ${formatDuration(max)}.`;
  return `From ${formatDuration(min)} to ${formatDuration(max)}.`;
}
