import { describe, it, expect, vi, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { apiClient } from "@/lib/api/apiClient";
import { refreshPublicSettings, usePublicSettings } from "./usePublicSettings";

function createWrapper(queryClient = new QueryClient()) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("usePublicSettings", () => {
  it("calls GET /api/v1/settings/public and returns the normalized model", async () => {
    const getSpy = vi.spyOn(apiClient, "get").mockResolvedValue({
      accepting_orders: true,
      cash_payment_enabled: true,
      cash_max_order_total: { amount_cents: 10000, currency: "USD" },
      pickup_address: null,
      pickup_hours: null,
      whatsapp_number: "+96170000000",
    });

    const { result } = renderHook(() => usePublicSettings(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getSpy).toHaveBeenCalledWith("/api/v1/settings/public", {});
    expect(result.current.data).toEqual({
      acceptingOrders: true,
      cashPaymentEnabled: true,
      cashMaxOrderTotal: { amountCents: 10000, currency: "USD" },
      pickupAddress: null,
      pickupHours: null,
      whatsappNumber: "96170000000",
    });
    expect(result.current.data).not.toHaveProperty("freeShippingThreshold");
  });

  it("surfaces a null whatsappNumber when the setting is not configured", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue({
      accepting_orders: true,
      cash_payment_enabled: true,
      cash_max_order_total: { amount_cents: 10000, currency: "USD" },
      pickup_address: null,
      pickup_hours: null,
      whatsapp_number: null,
    });

    const { result } = renderHook(() => usePublicSettings(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.whatsappNumber).toBeNull();
  });

  it("fetches once per session: a second component reuses the cached settings", async () => {
    const getSpy = vi.spyOn(apiClient, "get").mockResolvedValue(RAW);
    const queryClient = new QueryClient();

    const first = renderHook(() => usePublicSettings(), { wrapper: createWrapper(queryClient) });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    const second = renderHook(() => usePublicSettings(), { wrapper: createWrapper(queryClient) });

    expect(second.result.current.isSuccess).toBe(true);
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("refreshPublicSettings skips the browser cache and updates every reader", async () => {
    const getSpy = vi.spyOn(apiClient, "get").mockResolvedValueOnce(RAW);
    const queryClient = new QueryClient();
    const { result } = renderHook(() => usePublicSettings(), { wrapper: createWrapper(queryClient) });
    await waitFor(() => expect(result.current.data?.acceptingOrders).toBe(true));

    getSpy.mockResolvedValueOnce({ ...RAW, accepting_orders: false });
    await act(() => refreshPublicSettings(queryClient));

    expect(getSpy).toHaveBeenLastCalledWith("/api/v1/settings/public", { cache: "reload" });
    await waitFor(() => expect(result.current.data?.acceptingOrders).toBe(false));
  });
});

const RAW = {
  accepting_orders: true,
  cash_payment_enabled: true,
  cash_max_order_total: { amount_cents: 10000, currency: "USD" },
  pickup_address: null,
  pickup_hours: null,
  whatsapp_number: "+96170000000",
};
