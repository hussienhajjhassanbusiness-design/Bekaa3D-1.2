import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { DateField, isoDateOf } from "./DateField";
import { DateTimeField } from "./DateTimeField";
import { pickDate, pickDateTime } from "@/test/pickDate";

function Harness({ onChange, initial = "" }: { onChange: (v: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DateField
        label="From"
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
      <button type="button" onClick={() => setValue("")}>
        Clear
      </button>
    </>
  );
}

describe("DateField (walkthrough A9)", () => {
  it("picks day, then month by name, then year, so it never reads as month/day", () => {
    render(<Harness onChange={() => {}} />);
    const month = screen.getByRole("combobox", { name: "From: month" }) as HTMLSelectElement;
    expect(Array.from(month.options).map((o) => o.text).slice(0, 3)).toEqual(["Month", "January", "February"]);
    const order = screen.getAllByRole("combobox").map((s) => s.getAttribute("aria-label"));
    expect(order).toEqual(["From: day", "From: month", "From: year"]);
  });

  it("reports the ISO date once all three are chosen", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    pickDate("From", "2026-03-09");
    expect(onChange).toHaveBeenLastCalledWith("2026-03-09");
  });

  it("shows a stored value and follows a value reset from outside", () => {
    render(<Harness onChange={() => {}} initial="2026-12-25" />);
    expect(screen.getByRole("combobox", { name: "From: day" })).toHaveValue("25");
    expect(screen.getByRole("combobox", { name: "From: month" })).toHaveValue("12");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("combobox", { name: "From: day" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "From: year" })).toHaveValue("");
  });

  it("refuses a date that doesn't exist", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    pickDate("From", "2026-02-31");
    expect(onChange).not.toHaveBeenCalledWith("2026-02-31");
    expect(screen.getByText("That date doesn't exist.")).toBeInTheDocument();
    expect(isoDateOf({ day: "29", month: "2", year: "2028" })).toBe("2028-02-29");
  });

  it("DateTimeField joins the date and the time", () => {
    const onChange = vi.fn();
    render(<DateTimeField label="Start" value="" onChange={onChange} />);
    pickDateTime("Start", "2026-11-11T09:30");
    expect(onChange).toHaveBeenLastCalledWith("2026-11-11T09:30");
  });
});
