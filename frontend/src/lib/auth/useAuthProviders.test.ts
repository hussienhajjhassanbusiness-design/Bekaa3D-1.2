import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { apiClient } from "@/lib/api/apiClient";
import { useAuthProviders } from "./useAuthProviders";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useAuthProviders", () => {
  it("offers nothing while the answer is loading", () => {
    vi.spyOn(apiClient, "get").mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useAuthProviders());
    expect(result.current).toEqual({ google: false });
  });

  it("reads the flag from GET /api/v1/auth/providers", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ google: true });
    const { result } = renderHook(() => useAuthProviders());

    await waitFor(() => expect(result.current).toEqual({ google: true }));
    expect(get).toHaveBeenCalledWith("/api/v1/auth/providers");
  });

  it("stays off when the deployment says no", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ google: false });
    const { result } = renderHook(() => useAuthProviders());

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current).toEqual({ google: false });
  });

  it.each([{ google: "true" }, { google: 1 }, {}, null, "yes"])("stays off for the odd answer %j", async (body) => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(body);
    const { result } = renderHook(() => useAuthProviders());

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current).toEqual({ google: false });
  });

  it("stays off when the request fails", async () => {
    const get = vi.spyOn(apiClient, "get").mockRejectedValue({ kind: "network", message: "x" });
    const { result } = renderHook(() => useAuthProviders());

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current).toEqual({ google: false });
  });
});
