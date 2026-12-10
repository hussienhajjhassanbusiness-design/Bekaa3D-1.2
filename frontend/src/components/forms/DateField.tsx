"use client";

import { useId, useState } from "react";
import { FIELD_ERROR_CLASSES, FIELD_HINT_CLASSES, FIELD_LABEL_CLASSES, FieldErrorIcon, fieldControlClasses } from "./fieldStyles";

// A date picked as day, month name and year, so it never reads as
// month/day the way a US-locale <input type="date"> does (walkthrough A9).
// The value is the same "YYYY-MM-DD" string a date input gives, or "".

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const FIRST_YEAR = 2025;

export interface DateFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
  // Last year offered; defaults to next year.
  lastYear?: number;
}

interface Parts {
  day: string;
  month: string;
  year: string;
}

function partsOf(value: string): Parts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const [, year = "", month = "", day = ""] = match ?? [];
  if (!match) return { day: "", month: "", year: "" };
  return { year, month: String(Number(month)), day: String(Number(day)) };
}

// "YYYY-MM-DD" for a real calendar date, else "" (31 February is not one).
export function isoDateOf({ day, month, year }: Parts): string {
  if (!day || !month || !year) return "";
  const d = Number(day);
  const m = Number(month);
  const y = Number(year);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "";
  return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function DateField({ label, value, onChange, hint, error, lastYear }: DateFieldProps) {
  const id = useId();
  const [parts, setParts] = useState<Parts>(() => partsOf(value));
  const [synced, setSynced] = useState(value);
  // A value set from outside (cleared filters, a loaded record) replaces the picked parts.
  if (value !== synced) {
    setSynced(value);
    if (value !== isoDateOf(parts)) setParts(partsOf(value));
  }

  const complete = Boolean(parts.day && parts.month && parts.year);
  const invalid = complete && isoDateOf(parts) === "";
  const shownError = error ?? (invalid ? "That date doesn't exist." : undefined);
  const describedBy = [hint ? `${id}-hint` : null, shownError ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  const years: number[] = [];
  for (let y = lastYear ?? new Date().getFullYear() + 1; y >= FIRST_YEAR; y -= 1) years.push(y);
  if (parts.year && !years.includes(Number(parts.year))) years.push(Number(parts.year));

  function set(key: keyof Parts, next: string) {
    const updated = { ...parts, [key]: next };
    setParts(updated);
    const iso = isoDateOf(updated);
    setSynced(iso);
    if (iso !== value) onChange(iso);
  }

  const select = `${fieldControlClasses(Boolean(shownError))} min-w-0`;
  return (
    <fieldset aria-describedby={describedBy}>
      <legend className={FIELD_LABEL_CLASSES}>{label}</legend>
      <div className="mt-2 grid grid-cols-[4.5rem_1fr_5.5rem] gap-2">
        <select aria-label={`${label}: day`} className={select} value={parts.day} onChange={(e) => set("day", e.target.value)}>
          <option value="">Day</option>
          {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select aria-label={`${label}: month`} className={select} value={parts.month} onChange={(e) => set("month", e.target.value)}>
          <option value="">Month</option>
          {MONTH_NAMES.map((name, i) => (
            <option key={name} value={String(i + 1)}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label={`${label}: year`} className={select} value={parts.year} onChange={(e) => set("year", e.target.value)}>
          <option value="">Year</option>
          {years.map((y) => (
            <option key={y} value={String(y)}>
              {y}
            </option>
          ))}
        </select>
      </div>
      {hint && (
        <p id={`${id}-hint`} className={FIELD_HINT_CLASSES}>
          {hint}
        </p>
      )}
      {shownError && (
        <p id={`${id}-error`} className={FIELD_ERROR_CLASSES}>
          <FieldErrorIcon />
          {shownError}
        </p>
      )}
    </fieldset>
  );
}
