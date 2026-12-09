"use client";

import { useId, useState } from "react";
import { DateField } from "./DateField";
import { FIELD_LABEL_CLASSES, fieldControlClasses } from "./fieldStyles";

// DateField plus a time, for what was a datetime-local input (walkthrough A9).
// The value keeps that input's "YYYY-MM-DDTHH:mm" form, or "" until both are set.
export interface DateTimeFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
}

function split(value: string): { date: string; time: string } {
  const [date = "", time = ""] = value.split("T");
  return { date, time: time.slice(0, 5) };
}

export function DateTimeField({ label, value, onChange, hint, error }: DateTimeFieldProps) {
  const timeId = useId();
  const [parts, setParts] = useState(() => split(value));
  const [synced, setSynced] = useState(value);
  const joined = parts.date && parts.time ? `${parts.date}T${parts.time}` : "";
  if (value !== synced) {
    setSynced(value);
    if (value !== joined) setParts(split(value));
  }

  function set(next: { date: string; time: string }) {
    setParts(next);
    const combined = next.date && next.time ? `${next.date}T${next.time}` : "";
    setSynced(combined);
    if (combined !== value) onChange(combined);
  }

  return (
    <div className="flex flex-col gap-2">
      <DateField label={label} value={parts.date} onChange={(date) => set({ ...parts, date })} hint={hint} error={error} />
      <div className="max-w-40">
        <label htmlFor={timeId} className={FIELD_LABEL_CLASSES}>
          {label}: time
        </label>
        <input
          id={timeId}
          type="time"
          value={parts.time}
          onChange={(e) => set({ ...parts, time: e.target.value })}
          className={`mt-2 ${fieldControlClasses(Boolean(error))}`}
        />
      </div>
    </div>
  );
}
