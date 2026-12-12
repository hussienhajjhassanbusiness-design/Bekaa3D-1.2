import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { PhoneField } from "./PhoneField";

function Harness({ initial = "", onValue }: { initial?: string; onValue?: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <PhoneField
        label="Phone"
        hint="Pick the country, then type the number."
        value={value}
        onChange={(next) => {
          setValue(next);
          onValue?.(next);
        }}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

const shown = () => screen.getByTestId("value").textContent;

describe("PhoneField", () => {
  it("defaults to Lebanon +961 and sends +961 with the typed number", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Country code: Lebanon +961" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Phone"), "03 123 456");
    expect(shown()).toBe("+961 03 123 456");
  });

  it("sends nothing while the number is empty", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    await user.type(screen.getByLabelText("Phone"), "7");
    await user.clear(screen.getByLabelText("Phone"));
    expect(onValue).toHaveBeenLastCalledWith("");
  });

  it("shows a stored E.164 number as its country and national number", () => {
    render(<Harness initial="+33612345678" />);
    expect(screen.getByRole("button", { name: "Country code: France +33" })).toBeInTheDocument();
    expect(screen.getByLabelText("Phone")).toHaveValue("612345678");
  });

  it("searches the country list by name and picks with the keyboard", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByLabelText("Phone"), "6 12 34 56 78");
    await user.click(screen.getByRole("button", { name: /Country code/ }));
    const search = screen.getByRole("combobox", { name: "Search countries" });
    expect(search).toHaveFocus();
    expect(within(screen.getByRole("listbox")).getAllByRole("option").length).toBeGreaterThan(240);
    await user.type(search, "france");
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Country code: France +33" })).toHaveFocus();
    expect(shown()).toBe("+33 6 12 34 56 78");
  });

  it("searches by dial code and picks with a click", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /Country code/ }));
    await user.type(screen.getByRole("combobox"), "971");
    await user.click(screen.getByRole("option", { name: /United Arab Emirates/ }));
    expect(screen.getByRole("button", { name: "Country code: United Arab Emirates +971" })).toBeInTheDocument();
  });

  it("closes on Escape without changing the country", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /Country code/ }));
    await user.keyboard("{ArrowDown}{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Country code: Lebanon +961" })).toHaveFocus();
  });

  it("switches country when an international number is pasted", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByLabelText("Phone"));
    await user.paste("+44 7911 123456");
    expect(screen.getByRole("button", { name: "Country code: United Kingdom +44" })).toBeInTheDocument();
    expect(screen.getByLabelText("Phone")).toHaveValue("7911 123456");
    expect(shown()).toBe("+44 7911 123456");
  });

  it("links the hint and error to the number input", () => {
    render(<PhoneField label="Phone" hint="A hint." error="Enter a valid phone number." value="" onChange={() => {}} />);
    const input = screen.getByLabelText("Phone");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("A hint. Enter a valid phone number.");
  });

  it("re-splits when the value is replaced from outside", () => {
    const { rerender } = render(<PhoneField label="Phone" value="+9613123456" onChange={() => {}} />);
    rerender(<PhoneField label="Phone" value="+14155552671" onChange={() => {}} />);
    expect(screen.getByLabelText("Phone")).toHaveValue("4155552671");
    expect(screen.getByRole("button", { name: "Country code: United States +1" })).toBeInTheDocument();
  });
});
