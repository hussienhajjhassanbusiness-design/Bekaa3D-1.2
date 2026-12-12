"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import { FIELD_ERROR_CLASSES, FIELD_HINT_CLASSES, FIELD_LABEL_CLASSES, FieldErrorIcon, fieldControlClasses } from "./fieldStyles";
import { Icon } from "@/components/ui/Icon";
import {
  PHONE_NATIONAL_MAX,
  countryName,
  detectCountry,
  dialCodeFor,
  filterPhoneCountries,
  flagFor,
  joinPhone,
  phoneCountries,
  splitPhone,
  type PhoneParts,
} from "@/lib/phone/phoneCountries";

export interface PhoneFieldProps {
  label: string;
  hint?: string;
  error?: string;
  // `+<code> <national>`, or "" when no number is typed (ADR-038 d24).
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  autoComplete?: string;
  // The number input, so a form can focus the field on an error.
  ref?: Ref<HTMLInputElement>;
}

// A searchable country-code picker (every country, Lebanon +961 by default)
// beside a national-number input. Pasting `+33 6…` or `0033 6…` into the
// number switches the country. The server validates and stores E.164.
export function PhoneField({
  label,
  hint,
  error,
  value,
  onChange,
  onBlur,
  name,
  required,
  disabled,
  autoComplete = "tel-national",
  ref,
}: PhoneFieldProps) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const [parts, setParts] = useState<PhoneParts>(() => splitPhone(value));
  const [shown, setShown] = useState(value);
  // A value set from outside (a reset, an address loaded for editing) re-splits.
  if (value !== shown) {
    setShown(value);
    setParts(splitPhone(value, parts.country));
  }

  function commit(next: PhoneParts) {
    const joined = joinPhone(next);
    setParts(next);
    setShown(joined);
    onChange(joined);
  }

  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <div>
      <label htmlFor={inputId} className={FIELD_LABEL_CLASSES}>
        {label}
      </label>
      <div className="mt-2 flex gap-2">
        <CountryPicker
          country={parts.country}
          disabled={disabled}
          hasError={Boolean(error)}
          onSelect={(country) => commit({ country, national: parts.national })}
        />
        <input
          id={inputId}
          ref={ref}
          name={name}
          type="tel"
          inputMode="tel"
          autoComplete={autoComplete}
          required={required}
          disabled={disabled}
          maxLength={PHONE_NATIONAL_MAX}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={`${fieldControlClasses(Boolean(error))} min-w-0 flex-1`}
          value={parts.national}
          onChange={(event) => {
            const typed = event.target.value;
            commit(detectCountry(typed, parts.country) ?? { country: parts.country, national: typed });
          }}
          onBlur={onBlur}
        />
      </div>
      {hint && (
        <p id={hintId} className={FIELD_HINT_CLASSES}>
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className={FIELD_ERROR_CLASSES}>
          <FieldErrorIcon />
          {error}
        </p>
      )}
    </div>
  );
}

interface CountryPickerProps {
  country: string;
  disabled?: boolean;
  hasError: boolean;
  onSelect: (country: string) => void;
}

function CountryPicker({ country, disabled, hasError, onSelect }: CountryPickerProps) {
  const listId = useId();
  const optionPrefix = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const countries = useMemo(() => (open ? phoneCountries() : []), [open]);
  const matches = useMemo(() => filterPhoneCountries(countries, query), [countries, query]);
  const dialCode = dialCodeFor(country);

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    function closeOutside(event: MouseEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", closeOutside);
    return () => document.removeEventListener("mousedown", closeOutside);
  }, [open]);

  useEffect(() => {
    const option = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    option?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  function openList() {
    setQuery("");
    setActive(Math.max(0, phoneCountries().findIndex((c) => c.iso === country)));
    setOpen(true);
  }

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  }

  function choose(iso: string) {
    onSelect(iso);
    close(true);
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((current) => Math.min(Math.max(current + step, 0), Math.max(matches.length - 1, 0)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const picked = matches[active];
      if (picked) choose(picked.iso);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") {
      close(false);
    }
  }

  return (
    <div ref={wrapperRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Country code: ${countryName(country)} +${dialCode}`}
        onClick={() => (open ? close(false) : openList())}
        className={
          "flex min-h-12 items-center gap-1.5 rounded-control border bg-surface-container-lowest px-3 " +
          "font-body text-body-md text-on-surface transition-colors duration-200 ease-standard " +
          "disabled:cursor-not-allowed disabled:bg-surface-container-low disabled:opacity-50 " +
          (hasError ? "border-error ring-2 ring-error/20" : "border-outline enabled:hover:border-on-surface-variant")
        }
      >
        <span aria-hidden="true">{flagFor(country)}</span>
        <span>+{dialCode}</span>
        <Icon name="chevron-down" className="h-4 w-4 text-on-surface-variant" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-card border border-outline-variant bg-surface-container-lowest p-2 shadow-lg">
          <input
            ref={searchRef}
            type="text"
            role="combobox"
            aria-label="Search countries"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={matches[active] ? `${optionPrefix}-${matches[active].iso}` : undefined}
            placeholder="Search country or code"
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onSearchKey}
            className={fieldControlClasses(false)}
          />
          <ul ref={listRef} id={listId} role="listbox" aria-label="Countries" className="mt-2 max-h-64 overflow-y-auto">
            {matches.map((option, index) => (
              <li
                key={option.iso}
                id={`${optionPrefix}-${option.iso}`}
                role="option"
                aria-selected={option.iso === country}
                data-index={index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option.iso)}
                onMouseEnter={() => setActive(index)}
                className={`flex cursor-pointer items-center gap-2 rounded-control px-3 py-2 text-sm text-on-surface ${
                  index === active ? "bg-surface-container-high" : ""
                }`}
              >
                <span aria-hidden="true">{option.flag}</span>
                <span className="min-w-0 flex-1 truncate">{option.name}</span>
                <span className="text-on-surface-variant">+{option.dialCode}</span>
                {option.iso === country && <Icon name="check" className="h-4 w-4 text-primary" />}
              </li>
            ))}
            {matches.length === 0 && <li className="px-3 py-2 text-sm text-on-surface-variant">No country matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
