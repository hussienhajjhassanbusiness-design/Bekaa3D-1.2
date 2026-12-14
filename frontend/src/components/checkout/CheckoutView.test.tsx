import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { apiClient } from "@/lib/api/apiClient";
import type { ApiError } from "@/lib/api/ApiError";
import { addressesApi } from "@/lib/addresses/addressesApi";
import type { AddressReadDTO } from "@/lib/addresses/addressTypes";
import { cartApi } from "@/lib/cart/cartApi";
import type { CartLineReadDTO, CartReadDTO } from "@/lib/cart/cartTypes";
import { checkoutApi } from "@/lib/checkout/checkoutApi";
import { CHECKOUT_MESSAGES } from "@/lib/checkout/checkoutErrors";
import { CONSENT_COPY } from "@/lib/checkout/checkoutCopy";
import type { CheckoutReadDTO, CheckoutRequestDTO } from "@/lib/checkout/checkoutTypes";
import type { PublicSettingsRead } from "@/lib/settings/publicSettingsModel";
import { CheckoutView } from "./CheckoutView";

// /checkout end to end at the component level: the real hooks, a real
// QueryClient, and the network mocked at the API-module boundary only.

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/checkout/paymentRedirect", () => ({
  followPaymentRedirect: vi.fn(),
}));
import { useAuth } from "@/lib/auth/AuthProvider";
import { followPaymentRedirect } from "@/lib/checkout/paymentRedirect";
const mockedUseAuth = vi.mocked(useAuth);
const mockedRedirect = vi.mocked(followPaymentRedirect);

function signIn(emailVerified = true) {
  mockedUseAuth.mockReturnValue({
    user: {
      id: "u-1",
      email: "a@b.c",
      role: "customer",
      emailVerified,
      emailVerifiedAt: null,
      createdAt: "",
    },
    isAuthenticated: true,
    isLoading: false,
    isError: false,
    logout: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>);
}

const usd = (amount_cents: number) => ({ amount_cents, currency: "USD" });

function line(overrides: Partial<CartLineReadDTO> = {}): CartLineReadDTO {
  return {
    product_id: "p-dragon",
    product_type: "physical",
    name: "Articulated Dragon",
    slug: "dragon",
    cover_image: null,
    quantity: 2,
    snapshot_price: usd(1800),
    current_price: usd(1800),
    price_changed: false,
    max_quantity: 3,
    over_cap: false,
    purchasable: true,
    unpurchasable_reason: null,
    ...overrides,
  };
}
const STL = line({
  product_id: "p-stl",
  product_type: "stl",
  name: "Dragon STL",
  quantity: 1,
  max_quantity: null,
  snapshot_price: usd(900),
  current_price: usd(900),
});

function cartOf(items: CartLineReadDTO[]): CartReadDTO {
  return {
    id: items.length ? "cart-1" : null,
    items,
    contains_physical: items.some((i) => i.product_type === "physical"),
    contains_digital: items.some((i) => i.product_type === "stl"),
    subtotal: null,
    total: null,
    updated_at: null,
  };
}

const ADDRESS: AddressReadDTO = {
  id: "a-home",
  label: "Home",
  recipient_name: "Ada",
  phone: "+96170123456",
  governorate: "beqaa",
  city: "Zahle",
  area: null,
  street: "Main St",
  landmark_notes: "Blue door",
  is_default: true,
  created_at: "",
  updated_at: "",
};

const SETTINGS: PublicSettingsRead = {
  accepting_orders: true,
  cash_payment_enabled: true,
  cash_max_order_total: usd(10000),
  pickup_address: "Bekaa3D workshop, Zahle",
  pickup_hours: "Mon-Fri 10:00-18:00",
  whatsapp_number: null,
  manual_payment_hold_period: 604800,
};

function cashRead(overrides: Partial<CheckoutReadDTO["order"]> = {}): CheckoutReadDTO {
  return {
    order: {
      id: "o-1",
      order_number: "B3D-2026-000123",
      source: "cart",
      status: "in_progress",
      payment_method: "cash",
      fulfillment_method: "delivery",
      subtotal: usd(3600),
      tax: usd(0),
      total: usd(3600),
      placed_at: "2026-11-11T10:00:00Z",
      estimated_dispatch_at: "2026-11-14T10:00:00Z",
      delivery_fee_note: "The delivery fee is paid to the courier on delivery.",
      delivery_address: {
        recipient_name: "Ada",
        governorate: "beqaa",
        city: "Zahle",
        area: null,
        street: "Main St",
        landmark_notes: "Blue door",
      },
      payment_due: true,
      amount_due: usd(3600),
      lines: [
        {
          id: "l-1",
          product_id: "p-dragon",
          product_type: "physical",
          name: "Articulated Dragon",
          unit_price: usd(1800),
          quantity: 2,
          line_total: usd(3600),
          fulfillment_status: "pending",
        },
      ],
      ...overrides,
    },
    payment: null,
    dropped_lines: [],
  };
}

function onlineRead(
  dropped: string[] = [],
  redirect: string | null = "http://localhost:3000/checkout/return?order=B3D-2026-000124"
): CheckoutReadDTO {
  const base = cashRead({
    order_number: "B3D-2026-000124",
    status: "pending_payment",
    payment_method: "online",
    payment_due: false,
    amount_due: null,
  });
  return {
    ...base,
    payment: {
      id: "pay-1",
      status: "pending",
      provider: "mock",
      redirect_url: redirect,
    },
    dropped_lines: dropped.map((product_id) => ({
      product_id,
      reason: "already_owned" as const,
    })),
  };
}

function problem(
  status: number,
  code: string,
  extensions: Record<string, unknown> = {},
  extra: Partial<ApiError> = {}
): ApiError {
  return {
    kind: "http",
    status,
    code,
    title: "RAW TITLE",
    detail: "RAW DETAIL",
    message: "x",
    raw: {
      status,
      code,
      title: "RAW TITLE",
      detail: "RAW DETAIL",
      errors: [],
      ...extensions,
    },
    ...extra,
  };
}

let cart: CartReadDTO;
let settings: PublicSettingsRead;
let getCartSpy: MockInstance<typeof cartApi.getCart>;
let placeSpy: MockInstance<typeof checkoutApi.placeOrder>;

beforeEach(() => {
  signIn();
  cart = cartOf([line()]);
  settings = { ...SETTINGS };
  getCartSpy = vi.spyOn(cartApi, "getCart").mockImplementation(async () => cart);
  vi.spyOn(addressesApi, "listAddresses").mockResolvedValue({
    items: [ADDRESS],
  });
  vi.spyOn(apiClient, "get").mockImplementation(async (path: string) => {
    if (path === "/api/v1/settings/public") return settings;
    throw new Error(`unexpected GET ${path}`);
  });
  placeSpy = vi.spyOn(checkoutApi, "placeOrder");
});

afterEach(() => {
  vi.restoreAllMocks();
  mockedRedirect.mockReset();
});

function renderView() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(<CheckoutView />, { wrapper });
}

const user = () => userEvent.setup();

async function chooseDeliveryOnline(u: ReturnType<typeof userEvent.setup>) {
  await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
  await u.click(screen.getByRole("radio", { name: /Pay by transfer/ }));
  await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
}

function sentBodies(): CheckoutRequestDTO[] {
  return placeSpy.mock.calls.map((call) => call[0]);
}
function sentKeys(): string[] {
  return placeSpy.mock.calls.map((call) => call[1]);
}

describe("CheckoutView guards", () => {
  it("an unverified account gets truthful guidance and no form", async () => {
    signIn(false);
    renderView();
    expect(await screen.findByText(/You can place your order once your email is verified/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Resend the verification email" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Place order" })).not.toBeInTheDocument();
  });

  it("an empty cart cannot proceed", async () => {
    cart = cartOf([]);
    renderView();
    expect(await screen.findByText("Your cart is empty, so there's nothing to check out.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Place order" })).not.toBeInTheDocument();
  });

  it("unpurchasable / over-cap lines block checkout and are named, with a link back to the cart", async () => {
    cart = cartOf([
      line(),
      line({
        product_id: "p-lamp",
        name: "Moon Lamp",
        purchasable: false,
        unpurchasable_reason: "whatsapp_only",
      }),
    ]);
    renderView();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Moon Lamp can only be ordered through WhatsApp.");
    expect(within(alert).getByRole("link", { name: "Review your cart" })).toHaveAttribute("href", "/cart");
    expect(screen.queryByRole("button", { name: "Place order" })).not.toBeInTheDocument();
  });

  it("paused shop: banner, no form", async () => {
    settings = { ...SETTINGS, accepting_orders: false };
    renderView();
    expect(await screen.findByText(/isn't accepting orders right now/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Place order" })).not.toBeInTheDocument();
  });

  it("shows no total before checkout, only unit prices", async () => {
    renderView();
    await screen.findByRole("button", { name: "Place order" });
    expect(screen.queryByText(/^Total$/)).not.toBeInTheDocument();
    expect(screen.queryByText("$36.00")).not.toBeInTheDocument();
    expect(screen.getByText("$18.00")).toBeInTheDocument();
  });
});

describe("CheckoutView submission", () => {
  it("validates locally first and sends nothing while choices are missing", async () => {
    const u = user();
    renderView();
    await u.click(await screen.findByRole("button", { name: "Place order" }));
    expect(placeSpy).not.toHaveBeenCalled();
    expect(screen.getByText("Please check the highlighted details before placing your order.")).toBeInTheDocument();
    expect(screen.getByText("Choose delivery or pickup.")).toBeInTheDocument();
    expect(screen.getByText("Choose how you'd like to pay.")).toBeInTheDocument();
  });

  it("delivery + saved address + cash: exact body, response-backed confirmation, cart refetched", async () => {
    placeSpy.mockResolvedValue(cashRead());
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    // The default address is preselected from the customer's own address book.
    expect(await screen.findByRole("radio", { name: /Home/ })).toBeChecked();
    await u.click(screen.getByRole("radio", { name: /Pay in cash/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.cashTerms }));
    const cartReads = getCartSpy.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "Place order" }));

    expect(await screen.findByRole("heading", { name: "Order placed" })).toBeInTheDocument();
    expect(sentBodies()).toEqual([
      {
        payment_method: "cash",
        fulfillment_method: "delivery",
        address_id: "a-home",
        accept_terms: true,
        accept_cash_terms: true,
      },
    ]);
    expect(sentKeys()[0]).toMatch(/^[A-Za-z0-9._:-]{8,255}$/);
    expect(screen.getByText("B3D-2026-000123")).toBeInTheDocument();
    expect(screen.getByText(/Payment due in cash to the courier on delivery/)).toBeInTheDocument();
    expect(screen.getByText(/This order hasn't been paid yet\./)).toBeInTheDocument();
    expect(screen.queryByText(/payment (was )?successful/i)).not.toBeInTheDocument();
    expect(mockedRedirect).not.toHaveBeenCalled();
    // Phase 5E: the new order can be opened on its real order page.
    expect(screen.getByRole("link", { name: "View order" })).toHaveAttribute("href", "/account/orders/o-1");
    await waitFor(() => expect(getCartSpy.mock.calls.length).toBeGreaterThan(cartReads));
  });

  it("pickup + online: contact phone, no address, and the opaque redirect is followed as given", async () => {
    placeSpy.mockResolvedValue(onlineRead());
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Pickup/ }));
    expect(screen.getByText("Bekaa3D workshop, Zahle")).toBeInTheDocument();
    await u.type(screen.getByLabelText("Contact phone"), " 70 123 456 ");
    await u.click(screen.getByRole("radio", { name: /Pay by transfer/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("button", { name: "Place order" }));

    await waitFor(() =>
      expect(mockedRedirect).toHaveBeenCalledWith("http://localhost:3000/checkout/return?order=B3D-2026-000124")
    );
    expect(sentBodies()).toEqual([
      {
        payment_method: "online",
        fulfillment_method: "pickup",
        contact_phone: "+961 70 123 456",
        accept_terms: true,
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("awaiting payment");
  });

  it("STL only: no fulfillment, the final-sale consent, online only (cash disabled with the reason)", async () => {
    cart = cartOf([STL]);
    placeSpy.mockResolvedValue(onlineRead());
    const u = user();
    renderView();
    expect(await screen.findByText(/Your order only has digital files/)).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /^Delivery/ })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Pay in cash/ })).toBeDisabled();
    await u.click(screen.getByRole("radio", { name: /Pay by transfer/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.digitalFinalSale }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
    await waitFor(() => expect(placeSpy).toHaveBeenCalledTimes(1));
    expect(sentBodies()[0]).toEqual({
      payment_method: "online",
      accept_terms: true,
      accept_digital_final_sale: true,
    });
  });

  it("a double click places one request only", async () => {
    let resolve!: (value: CheckoutReadDTO) => void;
    placeSpy.mockImplementation(() => new Promise((r) => (resolve = r)));
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    const button = screen.getByRole("button", { name: "Place order" });
    await u.dblClick(button);
    await u.click(button);
    expect(placeSpy).toHaveBeenCalledTimes(1);
    resolve(onlineRead());
    await waitFor(() => expect(mockedRedirect).toHaveBeenCalledTimes(1));
  });

  it("CART_PRICE_CHANGED: names the lines, blocks until explicitly accepted, then resubmits with accepted_price_changes and a NEW key", async () => {
    placeSpy
      .mockRejectedValueOnce(
        problem(409, "CART_PRICE_CHANGED", {
          price_changes: [
            {
              product_id: "p-dragon",
              old_amount_cents: 1800,
              new_amount_cents: 2100,
              currency: "USD",
            },
          ],
        })
      )
      .mockResolvedValueOnce(onlineRead());
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    await u.click(screen.getByRole("button", { name: "Place order" }));

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Articulated Dragon");
    expect(banner).toHaveTextContent("$21.00");
    expect(screen.getByRole("button", { name: "Place order" })).toBeDisabled();
    expect(placeSpy).toHaveBeenCalledTimes(1);

    await u.click(screen.getByRole("button", { name: "Accept new prices" }));
    expect(placeSpy).toHaveBeenCalledTimes(1); // accepting never submits by itself
    await u.click(screen.getByRole("button", { name: "Place order" }));

    await waitFor(() => expect(placeSpy).toHaveBeenCalledTimes(2));
    expect(sentBodies()[1]!.accepted_price_changes).toEqual([
      { product_id: "p-dragon", amount_cents: 2100, currency: "USD" },
    ]);
    expect(sentKeys()[1]).not.toBe(sentKeys()[0]);
    await waitFor(() => expect(mockedRedirect).toHaveBeenCalled());
  });

  it("refused lines: named with reasons, cart refetched, form and cart kept, no success", async () => {
    placeSpy.mockRejectedValue(
      problem(422, "PRODUCT_NOT_PURCHASABLE", {
        lines: [{ product_id: "p-dragon", reason: "unavailable" }],
      })
    );
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    const reads = getCartSpy.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "Place order" }));
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Some items in your cart can't be ordered right now.");
    expect(notice).toHaveTextContent("Articulated Dragon is currently unavailable.");
    await waitFor(() => expect(getCartSpy.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.queryByRole("heading", { name: /Order placed|awaiting payment/ })).not.toBeInTheDocument();
    expect(screen.queryByText("RAW DETAIL")).not.toBeInTheDocument();
  });

  it("dropped_lines on an online order: says they weren't charged and waits for an explicit Continue to payment", async () => {
    cart = cartOf([line(), STL]);
    placeSpy.mockResolvedValue(onlineRead(["p-stl"]));
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    await u.click(screen.getByRole("radio", { name: /Pay by transfer/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.digitalFinalSale }));
    await u.click(screen.getByRole("button", { name: "Place order" }));

    expect(
      await screen.findByRole("heading", {
        name: "Your order is awaiting payment",
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/not included in your order because you already own them/)).toBeInTheDocument();
    expect(screen.getByText("Dragon STL")).toBeInTheDocument();
    expect(mockedRedirect).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "View order" })).toHaveAttribute("href", "/account/orders/o-1");
    await u.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(mockedRedirect).toHaveBeenCalledWith("http://localhost:3000/checkout/return?order=B3D-2026-000124");
  });

  it("an unknown outcome locks the form and retries with the SAME key and body", async () => {
    placeSpy.mockRejectedValueOnce({ kind: "timeout", message: "x", raw: undefined }).mockResolvedValueOnce(cashRead());
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    await u.click(screen.getByRole("radio", { name: /Pay in cash/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.cashTerms }));
    const reads = getCartSpy.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "Place order" }));

    expect(await screen.findByText(CHECKOUT_MESSAGES.uncertain)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Place order" })).not.toBeInTheDocument();
    expect(getCartSpy.mock.calls.length).toBe(reads);
    await u.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Order placed" })).toBeInTheDocument();
    expect(sentKeys()[1]).toBe(sentKeys()[0]);
    expect(sentBodies()[1]).toEqual(sentBodies()[0]);
  });

  it("a definitive refusal keeps the cart and the form (CASH_NOT_AVAILABLE)", async () => {
    placeSpy.mockRejectedValue(problem(422, "CASH_NOT_AVAILABLE"));
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    await u.click(screen.getByRole("radio", { name: /Pay in cash/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.cashTerms }));
    const reads = getCartSpy.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(await screen.findByText(CHECKOUT_MESSAGES.cashNotAvailable)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place order" })).toBeEnabled();
    expect(screen.getByText("Articulated Dragon")).toBeInTheDocument();
    expect(getCartSpy.mock.calls.length).toBe(reads);
  });

  it("cash above the public limit: CASH_PAYMENT_LIMIT_REACHED names the limit", async () => {
    placeSpy.mockRejectedValue(problem(422, "CASH_PAYMENT_LIMIT_REACHED", { reason: "order_total" }));
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    await u.click(screen.getByRole("radio", { name: /Pay in cash/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.cashTerms }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(
      await screen.findByText("This order is above the $100.00 limit for cash payment. You can pay by transfer instead.")
    ).toBeInTheDocument();
  });

  it("a server VALIDATION_ERROR on contact_phone becomes frontend copy on the field", async () => {
    placeSpy.mockRejectedValue(
      problem(
        422,
        "VALIDATION_ERROR",
        {},
        {
          errors: [
            {
              loc: ["body", "contact_phone"],
              msg: "RAW MSG",
              type: "value_error",
            },
          ],
        }
      )
    );
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Pickup/ }));
    await u.type(screen.getByLabelText("Contact phone"), "123");
    await u.click(screen.getByRole("radio", { name: /Pay by transfer/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Contact phone")).toHaveAccessibleDescription(
        /Enter a valid phone number for the country you picked\./
      )
    );
    expect(screen.queryByText("RAW MSG")).not.toBeInTheDocument();
  });

  it("502 PAYMENT_PROVIDER_UNAVAILABLE: the order exists unpaid, never shown as success; the cart is refetched", async () => {
    placeSpy.mockRejectedValue(
      problem(502, "PAYMENT_PROVIDER_UNAVAILABLE", {
        order_id: "o-9",
        order_number: "B3D-2026-000999",
      })
    );
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    const reads = getCartSpy.mock.calls.length;
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(await screen.findByRole("heading", { name: "Payment not started" })).toBeInTheDocument();
    expect(screen.getByText("B3D-2026-000999")).toBeInTheDocument();
    expect(screen.getByText(/nothing has been charged/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View order" })).toHaveAttribute("href", "/account/orders/o-9");
    await waitFor(() => expect(getCartSpy.mock.calls.length).toBeGreaterThan(reads));
  });

  it("CSRF and session expiry use safe copy; session expiry offers a login that returns to /checkout", async () => {
    placeSpy.mockRejectedValueOnce(problem(403, "CSRF_INVALID")).mockRejectedValueOnce(problem(401, "AUTH_REQUIRED"));
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(await screen.findByText(CHECKOUT_MESSAGES.csrf)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(await screen.findByRole("link", { name: "Log in again" })).toHaveAttribute(
      "href",
      "/login?returnTo=%2Fcheckout"
    );
  });
});

// Redesign Batch 6 — presentation over unchanged behaviour. Role/name/state
// assertions only (no layout selectors).
describe("CheckoutView layout (redesign Batch 6)", () => {
  it("one h1; numbered steps are h2 headings that also name their groups, in decision order", async () => {
    renderView();
    await screen.findByRole("button", { name: "Place order" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Delivery or pickup",
      "Payment",
      "Confirm",
      "Order summary",
    ]);
    expect(screen.getByRole("group", { name: "Delivery or pickup" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Payment" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Confirm" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Order summary" })).toBeInTheDocument();
  });

  it("the summary shows server unit prices only: no total, shipping, tax or discount row", async () => {
    renderView();
    const summary = await screen.findByRole("complementary", { name: "Order summary" });
    expect(within(summary).getByText("$18.00")).toBeInTheDocument();
    expect(summary).not.toHaveTextContent(/shipping|tax|discount|subtotal/i);
    expect(within(summary).queryByText(/^Total/)).not.toBeInTheDocument();
    expect(summary).toHaveTextContent(/calculated from current prices when you place your order/);
  });

  it("Place order comes after every decision in DOM (= keyboard) order", async () => {
    renderView();
    const place = await screen.findByRole("button", { name: "Place order" });
    const terms = screen.getByRole("checkbox", { name: CONSENT_COPY.terms });
    const delivery = screen.getByRole("radio", { name: /^Delivery/ });
    expect(delivery.compareDocumentPosition(terms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(terms.compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("STL only: a Delivery step explains email delivery, with no fulfillment group", async () => {
    cart = cartOf([STL]);
    renderView();
    expect(await screen.findByRole("heading", { level: 2, name: "Delivery" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Delivery or pickup" })).not.toBeInTheDocument();
    expect(screen.getByText(/Your order only has digital files/)).toBeInTheDocument();
  });

  it("while submitting: Place order is busy and disabled, the choices are locked, and the state is announced", async () => {
    let resolve!: (value: CheckoutReadDTO) => void;
    placeSpy.mockImplementation(() => new Promise((r) => (resolve = r)));
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    await u.click(screen.getByRole("button", { name: "Place order" }));
    const place = screen.getByRole("button", { name: "Place order" });
    expect(place).toBeDisabled();
    expect(place).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Placing your order…");
    expect(screen.getByRole("radio", { name: /Pay by transfer/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: CONSENT_COPY.terms })).toBeDisabled();
    expect(placeSpy).toHaveBeenCalledTimes(1);
    resolve(onlineRead());
    await waitFor(() => expect(mockedRedirect).toHaveBeenCalledTimes(1));
  });

  it("a price change keeps the old and new prices with visible Was / Now labels until accepted", async () => {
    placeSpy.mockRejectedValueOnce(
      problem(409, "CART_PRICE_CHANGED", {
        price_changes: [{ product_id: "p-dragon", old_amount_cents: 1800, new_amount_cents: 2100, currency: "USD" }],
      })
    );
    const u = user();
    renderView();
    await chooseDeliveryOnline(u);
    await u.click(screen.getByRole("button", { name: "Place order" }));
    const banner = await screen.findByRole("alert");
    expect(within(banner).getByText("Was")).toBeInTheDocument();
    expect(within(banner).getByText("Now")).toBeInTheDocument();
    expect(within(banner).getByText("$18.00")).toBeInTheDocument();
    expect(within(banner).getByText("$21.00")).toBeInTheDocument();
    expect(screen.getByText("Accept the new prices above before placing your order.")).toBeInTheDocument();
  });

  it("the cash confirmation shows the server's total and amount due, and never a paid state", async () => {
    placeSpy.mockResolvedValue(cashRead());
    const u = user();
    renderView();
    await u.click(await screen.findByRole("radio", { name: /^Delivery/ }));
    await u.click(screen.getByRole("radio", { name: /Pay in cash/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.cashTerms }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Order placed" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText(/hasn't been paid yet/)).toBeInTheDocument();
    expect(screen.queryByText(/\bpaid\b(?! yet)/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue shopping" })).toHaveAttribute("href", "/shop");
  });
});

describe("CheckoutView: manual provider (VS-050, ADR-049)", () => {
  function manualRead(): CheckoutReadDTO {
    const base = onlineRead([], null);
    return {
      ...base,
      order: { ...base.order, fulfillment_method: null, delivery_address: null },
      payment: {
        ...base.payment!,
        provider: "manual",
        redirect_url: null,
        next_step: "await_admin_contact",
        hold_expires_at: "2026-11-18T10:00:00Z",
      },
    };
  }

  async function placeStlOnline(u: ReturnType<typeof userEvent.setup>) {
    await u.click(await screen.findByRole("radio", { name: /Pay by transfer/ }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.digitalFinalSale }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
  }

  it("STL only: asks for a contact phone after CONTACT_PHONE_REQUIRED, then sends it with a new key", async () => {
    cart = cartOf([STL]);
    placeSpy
      .mockRejectedValueOnce(problem(422, "CONTACT_PHONE_REQUIRED"))
      .mockResolvedValueOnce(manualRead());
    const u = user();
    renderView();
    expect(screen.queryByLabelText(/Contact phone/)).not.toBeInTheDocument();
    await placeStlOnline(u);

    const phone = await screen.findByLabelText(/Contact phone/);
    expect(screen.getAllByText(CHECKOUT_MESSAGES.contactPhoneRequired).length).toBeGreaterThan(0);
    expect(sentBodies()[0]).not.toHaveProperty("contact_phone");

    await u.click(screen.getByRole("button", { name: "Place order" }));
    expect(placeSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Enter a phone number so we can contact you to arrange payment.")).toBeInTheDocument();

    await u.type(phone, " 70 123 456 ");
    await u.click(screen.getByRole("button", { name: "Place order" }));
    await waitFor(() => expect(placeSpy).toHaveBeenCalledTimes(2));
    expect(sentBodies()[1]).toEqual({
      payment_method: "online",
      accept_terms: true,
      accept_digital_final_sale: true,
      contact_phone: "+961 70 123 456",
    });
    expect(sentKeys()[1]).not.toBe(sentKeys()[0]);
  });

  it("await_admin_contact: says the admin will contact them, shows hold_expires_at, never a payment page", async () => {
    cart = cartOf([STL]);
    placeSpy.mockResolvedValue(manualRead());
    const u = user();
    renderView();
    await placeStlOnline(u);

    expect(await screen.findByRole("heading", { name: "Your order is awaiting payment" })).toBeInTheDocument();
    expect(screen.getByText(/We'll contact you by WhatsApp or phone to arrange payment/)).toBeInTheDocument();
    const hold = screen.getByText(/this order will be cancelled after/);
    expect(within(hold).getByText((_, el) => el?.tagName === "TIME")).toHaveAttribute(
      "datetime",
      "2026-11-18T10:00:00Z"
    );
    expect(screen.queryByText(/payment page/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue to payment/ })).not.toBeInTheDocument();
    expect(mockedRedirect).not.toHaveBeenCalled();
  });

  it("MANUAL_ORDER_LIMIT_REACHED names the limit and keeps the form", async () => {
    cart = cartOf([STL]);
    placeSpy.mockRejectedValue(problem(422, "MANUAL_ORDER_LIMIT_REACHED", { max_open_orders: 3 }));
    const u = user();
    renderView();
    await placeStlOnline(u);
    expect(
      await screen.findByText(
        "You already have 3 orders waiting for payment. Complete or cancel one of them before placing another."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place order" })).toBeEnabled();
  });
});

describe("CheckoutView: the transfer option", () => {
  const transfer = () => screen.getByRole("radio", { name: /Pay by transfer/ });

  it("is preselected for an STL-only cart, where cash can't be used", async () => {
    cart = cartOf([STL]);
    placeSpy.mockResolvedValue(onlineRead());
    const u = user();
    renderView();
    await waitFor(() => expect(transfer()).toBeChecked());
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.terms }));
    await u.click(screen.getByRole("checkbox", { name: CONSENT_COPY.digitalFinalSale }));
    await u.click(screen.getByRole("button", { name: "Place order" }));
    await waitFor(() => expect(placeSpy).toHaveBeenCalledTimes(1));
    expect(sentBodies()[0]?.payment_method).toBe("online");
  });

  it("is preselected when the shop has cash switched off", async () => {
    settings = { ...SETTINGS, cash_payment_enabled: false };
    renderView();
    await waitFor(() => expect(transfer()).toBeChecked());
  });

  it("is not preselected while cash is a real choice", async () => {
    renderView();
    expect(await screen.findByRole("radio", { name: /Pay in cash/ })).toBeEnabled();
    expect(transfer()).not.toBeChecked();
  });

  it("shows a phone, never an 'opens another page' icon", async () => {
    renderView();
    const card = (await screen.findByRole("radio", { name: /Pay by transfer/ })).closest("label")!;
    expect(card.querySelector("svg[data-icon='call']")).not.toBeNull();
    expect(card.querySelector("svg[data-icon='open-in-new']")).toBeNull();
  });

  it("CASH_NOT_AVAILABLE explains that cash can't be used here and points to the transfer", () => {
    expect(CHECKOUT_MESSAGES.cashNotAvailable).toMatch(/^Cash isn't available for this order\. You can pay by transfer/);
  });
});

describe("CheckoutView: totals before placing the order (ADR-056)", () => {
  it("shows the server's total right above Place order, with the courier-fee note", async () => {
    cart = { ...cartOf([line()]), subtotal: usd(3600), total: usd(3600) };
    renderView();

    const button = await screen.findByRole("button", { name: "Place order" });
    const summary = screen.getByRole("region", { name: "Order summary" });
    const totalRow = within(summary).getByText("Total").closest("div")!;
    expect(totalRow).toHaveTextContent("$36.00");
    // DOM order is visual order: the total comes before the button.
    expect(totalRow.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(summary).getByText("Delivery fee is paid to the courier, not included here.")).toBeInTheDocument();
  });

  it("shows no courier note for a digital-only cart", async () => {
    cart = { ...cartOf([STL]), subtotal: usd(900), total: usd(900) };
    renderView();
    await screen.findByRole("button", { name: "Place order" });
    expect(screen.queryByText(/Delivery fee is paid to the courier/)).not.toBeInTheDocument();
  });

  it("falls back to honest wording when the server gives no total", async () => {
    renderView();
    await screen.findByRole("button", { name: "Place order" });
    expect(screen.getByText(/calculated from current prices when you place your order/)).toBeInTheDocument();
  });

  it("shows how long a transfer order is held, from the public setting", async () => {
    settings = { ...SETTINGS, manual_payment_hold_period: 3 * 86400 };
    renderView();
    expect(await screen.findByText(/We hold your order for 3 days\./)).toBeInTheDocument();
  });
});
