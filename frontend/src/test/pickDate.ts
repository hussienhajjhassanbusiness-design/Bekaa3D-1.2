import { fireEvent, screen, within } from "@testing-library/react";
import { MONTH_NAMES } from "@/components/forms/DateField";

// Sets a DateField (day, month and year selects) to "YYYY-MM-DD", or clears it with "".
export function pickDate(label: string, iso: string, container?: HTMLElement): void {
  const scope = container ? within(container) : screen;
  const [year = "", month = "", day = ""] = iso ? iso.split("-") : [];
  fireEvent.change(scope.getByRole("combobox", { name: `${label}: day` }), { target: { value: day ? String(Number(day)) : "" } });
  fireEvent.change(scope.getByRole("combobox", { name: `${label}: month` }), {
    target: { value: month ? String(Number(month)) : "" },
  });
  fireEvent.change(scope.getByRole("combobox", { name: `${label}: year` }), { target: { value: year } });
}

export const monthName = (month: number): string => MONTH_NAMES[month - 1] ?? "";

// Sets a DateTimeField to "YYYY-MM-DDTHH:mm".
export function pickDateTime(label: string, value: string, container?: HTMLElement): void {
  const scope = container ? within(container) : screen;
  const [date = "", time = ""] = value.split("T");
  pickDate(label, date, container);
  fireEvent.change(scope.getByLabelText(`${label}: time`), { target: { value: time } });
}
