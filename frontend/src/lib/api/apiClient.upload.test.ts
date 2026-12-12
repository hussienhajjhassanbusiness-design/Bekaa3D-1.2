import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { apiClient } from "./apiClient";

// A minimal stand-in for XMLHttpRequest: the test drives progress and the response.
class FakeXhr {
  static last: FakeXhr | null = null;
  method = "";
  path = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  timeout = 0;
  status = 0;
  responseText = "";
  responseHeaders: Record<string, string> = {};
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  aborted = false;

  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, path: string) {
    this.method = method;
    this.path = path;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  respond(status: number, body: unknown, headers: Record<string, string> = {}) {
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.responseHeaders = headers;
    this.onload?.();
  }
}

const PATH = "/api/v1/admin/products/p1/images";

beforeEach(() => {
  FakeXhr.last = null;
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  document.cookie = "csrf_token=abc123";
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
});

describe("apiClient.postFormWithProgress", () => {
  it("POSTs the form with the CSRF header, reports progress and resolves the JSON body", async () => {
    const onProgress = vi.fn();
    const formData = new FormData();
    const pending = apiClient.postFormWithProgress(PATH, formData, { csrf: true, onProgress });
    await vi.waitFor(() => expect(FakeXhr.last).not.toBeNull());
    const xhr = FakeXhr.last!;

    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 0, total: 0 });
    xhr.respond(201, { id: "img1" });

    await expect(pending).resolves.toEqual({ id: "img1" });
    expect(onProgress.mock.calls).toEqual([[25]]);
    expect([xhr.method, xhr.path, xhr.body]).toEqual(["POST", PATH, formData]);
    expect(xhr.headers).toEqual({ "X-CSRF-Token": "abc123" });
    expect(xhr.timeout).toBe(120_000);
  });

  it("turns a problem response into an ApiError with the real status", async () => {
    const pending = apiClient.postFormWithProgress(PATH, new FormData(), { csrf: true });
    await vi.waitFor(() => expect(FakeXhr.last).not.toBeNull());
    FakeXhr.last!.respond(422, { type: "about:blank", title: "Upload rejected", status: 422, code: "UPLOAD_REJECTED" });
    await expect(pending).rejects.toMatchObject({ kind: "http", status: 422, code: "UPLOAD_REJECTED" });
  });

  it("maps a network failure, a timeout and an abort to the client's error kinds", async () => {
    const failing = apiClient.postFormWithProgress(PATH, new FormData());
    await vi.waitFor(() => expect(FakeXhr.last).not.toBeNull());
    FakeXhr.last!.onerror?.();
    await expect(failing).rejects.toMatchObject({ kind: "network" });

    FakeXhr.last = null;
    const slow = apiClient.postFormWithProgress(PATH, new FormData());
    await vi.waitFor(() => expect(FakeXhr.last).not.toBeNull());
    FakeXhr.last!.ontimeout?.();
    await expect(slow).rejects.toMatchObject({ kind: "timeout" });

    FakeXhr.last = null;
    const controller = new AbortController();
    const cancelled = apiClient.postFormWithProgress(PATH, new FormData(), { signal: controller.signal });
    await vi.waitFor(() => expect(FakeXhr.last).not.toBeNull());
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ kind: "network" });
    expect(FakeXhr.last!.aborted).toBe(true);
  });

  it("never sends when the CSRF cookie is missing or the path is not an /api path", async () => {
    document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/";
    await expect(apiClient.postFormWithProgress(PATH, new FormData(), { csrf: true })).rejects.toMatchObject({
      kind: "csrf",
    });
    await expect(apiClient.postFormWithProgress("https://evil.example/x", new FormData())).rejects.toThrow();
    expect(FakeXhr.last).toBeNull();
  });
});
