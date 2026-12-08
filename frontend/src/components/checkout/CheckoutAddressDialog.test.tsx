import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { addressesApi } from "@/lib/addresses/addressesApi";
import type { AddressReadDTO } from "@/lib/addresses/addressTypes";
import { CheckoutAddressDialog } from "./CheckoutAddressDialog";

const CREATED: AddressReadDTO = {
  id: "addr-new",
  label: "Office",
  recipient_name: "Jane Doe",
  phone: "+96171123456",
  governorate: "north",
  city: "Tripoli",
  area: null,
  street: null,
  landmark_notes: "Above the pharmacy",
  is_default: true,
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
};

function renderInCheckoutForm(onCreated = vi.fn(), onCheckoutSubmit = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onCheckoutSubmit();
      }}
    >
      <CheckoutAddressDialog onCreated={onCreated} isFirstAddress />
    </form>,
    { wrapper }
  );
  return { onCreated, onCheckoutSubmit };
}

async function fillAddress(user: ReturnType<typeof userEvent.setup>) {
  const dialog = screen.getByRole("dialog", { name: "Add a delivery address" });
  await user.type(within(dialog).getByLabelText(/^label/i), "Office");
  await user.type(within(dialog).getByLabelText(/recipient name/i), "Jane Doe");
  await user.type(within(dialog).getByLabelText(/^phone/i), "71 123 456");
  await user.selectOptions(within(dialog).getByLabelText(/governorate/i), "north");
  await user.type(within(dialog).getByLabelText(/^city/i), "Tripoli");
  await user.type(within(dialog).getByLabelText(/landmark notes/i), "Above the pharmacy");
  return dialog;
}

afterEach(() => vi.restoreAllMocks());

describe("CheckoutAddressDialog", () => {
  it("saves a new address from checkout and hands back the server's id", async () => {
    const create = vi.spyOn(addressesApi, "createAddress").mockResolvedValue(CREATED);
    vi.spyOn(addressesApi, "listAddresses").mockResolvedValue({ items: [CREATED] });
    const user = userEvent.setup();
    const { onCreated, onCheckoutSubmit } = renderInCheckoutForm();

    await user.click(screen.getByRole("button", { name: "Add a new address" }));
    const dialog = await fillAddress(user);
    await user.click(within(dialog).getByRole("button", { name: "Save and use this address" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("addr-new"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Saving the address must never place the order around it.
    expect(onCheckoutSubmit).not.toHaveBeenCalled();
  });

  it("renders outside the checkout form, so its fields are not part of it", async () => {
    const user = userEvent.setup();
    renderInCheckoutForm();
    await user.click(screen.getByRole("button", { name: "Add a new address" }));
    expect(screen.getByRole("dialog").closest("form[class]")).toBeNull();
    expect(document.querySelectorAll("form form")).toHaveLength(0);
  });

  it("cancelling closes the dialog without saving or submitting checkout", async () => {
    const create = vi.spyOn(addressesApi, "createAddress");
    const user = userEvent.setup();
    const { onCreated, onCheckoutSubmit } = renderInCheckoutForm();

    await user.click(screen.getByRole("button", { name: "Add a new address" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onCheckoutSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Add a new address" })).toHaveFocus();
  });
});
