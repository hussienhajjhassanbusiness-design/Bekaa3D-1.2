import { describe, it, expect, vi, afterEach } from "vitest";
import { apiClient } from "./apiClient";

afterEach(() => vi.restoreAllMocks());

describe("apiClient.getBlob", () => {
  it("returns the bytes and the RFC 6266 filename* (preferred over the ASCII fallback)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "Content-Disposition": "attachment; filename=\"_.png\"; filename*=UTF-8''%D8%B1%D8%B3%D9%85.png" },
      })
    );
    const result = await apiClient.getBlob("/api/v1/admin/x/download");
    expect(result.filename).toBe("رسم.png");
    expect(result.blob.size).toBe(3);
  });

  it("falls back to the quoted filename, or null without the header", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("x", { status: 200, headers: { "Content-Disposition": 'attachment; filename="sketch.jpg"' } }))
      .mockResolvedValueOnce(new Response("x", { status: 200 }));
    expect((await apiClient.getBlob("/api/v1/a")).filename).toBe("sketch.jpg");
    expect((await apiClient.getBlob("/api/v1/a")).filename).toBeNull();
  });

  it("throws a parsed ApiError with the status on a Problem response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ type: "about:blank", title: "t", status: 404, detail: "d", code: "NOT_FOUND", errors: [] }), {
        status: 404,
        headers: { "Content-Type": "application/problem+json" },
      })
    );
    await expect(apiClient.getBlob("/api/v1/a")).rejects.toMatchObject({ kind: "http", status: 404, code: "NOT_FOUND" });
  });

  it("refuses a non-/api/ path and maps a failed fetch to a network error", async () => {
    await expect(apiClient.getBlob("https://evil.example/x")).rejects.toThrow();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    await expect(apiClient.getBlob("/api/v1/a")).rejects.toMatchObject({ kind: "network" });
  });

  it("sends X-CSRF-Token only when csrf: true (GET /me/export), and keeps Retry-After on a refusal", async () => {
    document.cookie = "csrf_token=blob-tok; path=/";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: "RATE_LIMITED" }), { status: 429, headers: { "Retry-After": "120" } })
      );
    await apiClient.getBlob("/api/v1/me/export", { csrf: true });
    await apiClient.getBlob("/api/v1/a");
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("X-CSRF-Token")).toBe("blob-tok");
    expect(new Headers(fetchMock.mock.calls[1]![1]?.headers).get("X-CSRF-Token")).toBeNull();
    await expect(apiClient.getBlob("/api/v1/me/export", { csrf: true })).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 120,
    });
    document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
  });

  it("refuses to send csrf: true without a csrf_token cookie", async () => {
    document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(apiClient.getBlob("/api/v1/me/export", { csrf: true })).rejects.toMatchObject({ kind: "csrf" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("apiClient.del with a body", () => {
  it("sends the JSON body with Content-Type and the CSRF header (DELETE /api/v1/me)", async () => {
    document.cookie = "csrf_token=del-tok; path=/";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    await apiClient.del("/api/v1/me", { csrf: true, body: { current_password: "pw" } });
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.method).toBe("DELETE");
    expect(JSON.parse(String(init?.body))).toEqual({ current_password: "pw" });
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("del-tok");
    document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
  });
});
