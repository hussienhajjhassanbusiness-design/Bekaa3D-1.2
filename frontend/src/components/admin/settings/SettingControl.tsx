"use client";

import { fieldControlClasses } from "@/components/forms/fieldStyles";
import { useId, useState } from "react";
import { TextField } from "@/components/forms/TextField";
import { PhoneField } from "@/components/forms/PhoneField";
import { MoneyInput } from "@/components/forms/MoneyInput";
import type { DurationSetting, EditableSetting, EditableSettingValue } from "./settingTypes";
import {
  bestUnit,
  durationRangeText,
  UNIT_SECONDS,
  unitsFor,
  type DurationUnit,
} from "@/lib/admin/settings/durationUnits";

export interface SettingControlProps {
  setting: EditableSetting;
  onChange: (value: EditableSettingValue) => void;
}

// #SHARED-TYPED-SETTING-CONTROL
//
// The one renderer that owns type -> control selection. Adding a new
// backend setting never requires a new hand-built form here — only a new
// EditableSetting variant (settingTypes.ts) and, later, an adapter
// mapping for it. Never a raw JSON editor; no network calls; no server-
// state ownership; no persistence beyond the props/callback it's given.
export function SettingControl({ setting, onChange }: SettingControlProps) {
  const labelId = useId();
  const descriptionId = useId();
  const inputId = useId();
  const hasDescription = Boolean(setting.description);
  const describedBy = hasDescription ? descriptionId : undefined;

  if (setting.type === "boolean") {
    return (
      <div>
        <span id={labelId} className="font-label text-label-sm uppercase text-on-surface">
          {setting.label}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={setting.value}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          onClick={() => onChange(!setting.value)}
          // 44x44 tap area around the 44x24 track.
          className="mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        >
          <span
            aria-hidden="true"
            className={`inline-flex h-6 w-11 items-center rounded-full transition-colors duration-200 motion-reduce:transition-none ${
              setting.value ? "bg-primary" : "bg-outline"
            }`}
          >
            <span
              className={`h-5 w-5 rounded-full bg-surface-container-lowest shadow-sm transition-transform duration-200 motion-reduce:transition-none ${
                setting.value ? "translate-x-5" : "translate-x-0.5"
              }`}
            />
          </span>
        </button>
        {hasDescription && (
          <p id={descriptionId} className="mt-1 text-xs text-on-surface-variant">
            {setting.description}
          </p>
        )}
      </div>
    );
  }

  if (setting.type === "number") {
    return (
      <div>
        <label htmlFor={inputId} className="block font-label text-label-sm uppercase text-on-surface">
          {setting.label}
          {setting.unit && <span className="font-normal"> ({setting.unit})</span>}
        </label>
        <input
          id={inputId}
          type="number"
          // `value=""` (never `NaN`/`0`) is what makes a null/"not
          // configured" numeric setting render as a genuinely empty
          // field instead of a misleading zero.
          value={setting.value === null ? "" : setting.value}
          min={setting.min}
          max={setting.max}
          step={setting.step}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value === "" ? null : event.target.valueAsNumber)}
          className={`mt-2 ${fieldControlClasses(false)}`}
        />
        {hasDescription && (
          <p id={descriptionId} className="mt-1 text-xs text-on-surface-variant">
            {setting.description}
          </p>
        )}
      </div>
    );
  }

  if (setting.type === "duration") {
    return <DurationControl setting={setting} onChange={onChange} />;
  }

  if (setting.type === "money") {
    return (
      <MoneyInput
        label={setting.label}
        hint={setting.description}
        currencyLabel={setting.value?.currency ?? "USD"}
        valueCents={setting.value?.amountCents ?? null}
        onChangeCents={(cents) =>
          onChange(cents === null ? null : { amountCents: cents, currency: setting.value?.currency ?? "USD" })
        }
      />
    );
  }

  if (setting.type === "json") {
    // No V1 setting actually has this type — a minimal, honest
    // non-editable fallback rather than a raw JSON textarea editor.
    return (
      <div>
        <span className="font-label text-label-sm uppercase text-on-surface">{setting.label}</span>
        <p className="mt-1 text-xs text-on-surface-variant">
          This setting can&rsquo;t be edited from this screen.
        </p>
      </div>
    );
  }

  if (PHONE_SETTING_KEYS.has(setting.key)) {
    return (
      <PhoneField
        label={setting.label}
        hint={setting.description}
        autoComplete="off"
        value={setting.value}
        onChange={onChange}
      />
    );
  }

  return (
    <TextField
      label={setting.label}
      hint={setting.description}
      value={setting.value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

// String settings that hold a phone number; the backend stores them E.164 (ADR-038 d24).
const PHONE_SETTING_KEYS: ReadonlySet<string> = new Set(["whatsapp_number"]);

// A whole number of minutes, hours or days; the value stays in seconds.
function DurationControl({ setting, onChange }: { setting: DurationSetting; onChange: (value: number | null) => void }) {
  const inputId = useId();
  const unitId = useId();
  const hintId = useId();
  const units = unitsFor(setting.min, setting.max);
  const [unit, setUnit] = useState<DurationUnit>(() => bestUnit(setting.value, units));
  const [synced, setSynced] = useState(setting.value);
  // A value from outside (discard, another admin's save) may not fit the chosen unit.
  if (setting.value !== synced) {
    setSynced(setting.value);
    if (setting.value !== null && setting.value % UNIT_SECONDS[unit] !== 0) setUnit(bestUnit(setting.value, units));
  }
  const amount = setting.value === null ? "" : String(setting.value / UNIT_SECONDS[unit]);
  const hint = [setting.description, durationRangeText(setting.min, setting.max)].filter(Boolean).join(" ");

  function emit(nextAmount: string, nextUnit: DurationUnit) {
    const n = Number(nextAmount);
    const seconds = nextAmount === "" || !Number.isFinite(n) ? null : Math.round(n * UNIT_SECONDS[nextUnit]);
    setSynced(seconds);
    onChange(seconds);
  }

  return (
    <div>
      <label htmlFor={inputId} className="block font-label text-label-sm uppercase text-on-surface">
        {setting.label}
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={inputId}
          type="number"
          min={0}
          step={1}
          value={amount}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => emit(event.target.value, unit)}
          className={`${fieldControlClasses(false)} max-w-32`}
        />
        <select
          id={unitId}
          aria-label={`${setting.label}: unit`}
          value={unit}
          onChange={(event) => {
            const next = event.target.value as DurationUnit;
            setUnit(next);
            emit(amount, next);
          }}
          className={`${fieldControlClasses(false)} max-w-36`}
        >
          {units.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </div>
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-on-surface-variant">
          {hint}
        </p>
      )}
    </div>
  );
}
