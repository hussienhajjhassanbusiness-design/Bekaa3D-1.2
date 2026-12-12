import type { ApiError } from "./ApiError";
import { parseProblemBody } from "./problem";
import { readCsrfToken, CSRF_HEADER_NAME } from "@/lib/auth/csrf";

// FRONTEND-VERTICAL-SLICE-PLAN.md §13, point 2: "a frontend-only operational
// default, not a backend contract — proposed 10s for the health check
// specifically, overridable per call." This is the client's own default,
// overridable per call via ApiClientRequestOptions.timeoutMs.
const DEFAULT_TIMEOUT_MS = 10_000;

// Small, status-code-keyed fallback table (§13 point 9). Deliberately NOT
// the raw backend `detail`/`raw` text — that field's safety for end-user
// display is unconfirmed. The 5xx and network strings are the plan's own
// examples, used verbatim; the 4xx and timeout strings are this task's own
// minimal, safe extrapolation (the plan gives no exact string for either).
const MESSAGE_SERVER_ERROR = "Something went wrong. Please try again.";
const MESSAGE_CLIENT_ERROR = "There was a problem with your request. Please try again.";
const MESSAGE_NETWORK = "We couldn't reach the server.";
const MESSAGE_TIMEOUT = "The server took too long to respond. Please try again.";

export interface ApiClientRequestOptions {
  timeoutMs?: number;
  // FVS-003 BATCH 3A Part C — explicit opt-in only (confirmed contract:
  // required for refresh/logout/every authenticated write; NOT required
  // for login or FVS-002's anonymous POSTs). Never a blanket auto-attach —
  // callers that don't need it simply never pass this.
  csrf?: boolean;
}

export interface ApiClientGetOptions extends ApiClientRequestOptions {
  // The browser HTTP cache mode; "reload" skips a cached copy (see refreshPublicSettings).
  cache?: RequestCache;
}

// Phase 5D (FVS-026) — POST /api/v1/checkout requires an `Idempotency-Key`
// request header (openapi.json, backend 2dfb27b). Extra request headers are
// an explicit per-call opt-in on post() only. They are applied first, so a
// caller can never override Content-Type or the CSRF header.
export interface ApiClientPostOptions extends ApiClientRequestOptions {
  headers?: Readonly<Record<string, string>>;
}

// Phase 3 — admin DELETE (e.g. product delete) sends its optimistic-
// concurrency `version` as a query parameter, per the confirmed contract
// (DELETE /api/v1/admin/products/{id}?version=N). Values are stringified
// with String() — callers pass the real cents/int/string value, never a
// pre-serialized query string.
export interface ApiClientDeleteOptions extends ApiClientRequestOptions {
  query?: Record<string, string | number>;
  // A JSON body, e.g. DELETE /api/v1/me's {current_password}.
  body?: unknown;
}

function appendQuery(path: string, query?: Record<string, string | number>): string {
  if (!query || Object.keys(query).length === 0) {
    return path;
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    params.set(key, String(value));
  }
  return `${path}?${params.toString()}`;
}

function fallbackHttpMessage(status: number): string {
  return status >= 500 ? MESSAGE_SERVER_ERROR : MESSAGE_CLIENT_ERROR;
}

function networkError(): ApiError {
  return { kind: "network", message: MESSAGE_NETWORK, raw: undefined };
}

function timeoutError(): ApiError {
  return { kind: "timeout", message: MESSAGE_TIMEOUT, raw: undefined };
}

const MESSAGE_CSRF = "Unable to verify your session. Please refresh the page and try again.";

// FVS-003 BATCH 3A Part C — a missing CSRF cookie when one was explicitly
// required is a local precondition failure, not a server response: no
// request is ever sent, and no fake token is ever invented.
function missingCsrfError(): ApiError {
  return { kind: "csrf", message: MESSAGE_CSRF, raw: undefined };
}

// FVS-002 BATCH 3 Part A (FVS-002-IMPLEMENTATION-PLAN.md §1 row 13) — parses
// only a valid finite non-negative whole-seconds Retry-After value. Anything
// else (missing header, non-numeric, negative, fractional) resolves
// undefined rather than guessed — this deliberately does not implement the
// HTTP-date form of Retry-After, since the confirmed contract states whole
// seconds only.
const WHOLE_SECONDS_PATTERN = /^[0-9]+$/;

function parseRetryAfterSeconds(headers: { get(name: string): string | null } | undefined): number | undefined {
  const raw = headers?.get("Retry-After");
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!WHOLE_SECONDS_PATTERN.test(trimmed)) {
    return undefined;
  }
  return Number(trimmed);
}

// §13 point 1: apiClient calls only relative `/api/...` paths — never an
// absolute or cross-origin URL. This is the entire path contract; kept
// minimal per instruction, not a general-purpose URL framework.
function assertApiPath(path: string): void {
  if (!path.startsWith("/api/")) {
    throw new Error(`apiClient: path must start with "/api/", received "${path}"`);
  }
}

// FVS002-T06 — the shared transport core behind both get() and post():
// same path assertion, same AbortController-driven timeout, same success
// contract (2xx + empty/unparseable body resolves undefined, never an
// ApiError), same failure contract (delegates to T08's single
// parseProblemBody — never duplicated). get()/post() differ only in what
// RequestInit they pass in; this function's own behavior is otherwise
// untouched from FVS001-T09's original get()-only implementation.
async function request<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
  assertApiPath(path);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: {
    ok: boolean;
    status: number;
    text: () => Promise<string>;
    headers?: { get(name: string): string | null };
  };
  try {
    response = await fetch(path, { ...init, signal: controller.signal });
  } catch {
    // §13 point 5: an aborted request (our own timeout) vs. point 4: any
    // other rejection (offline, DNS failure, connection refused, etc.) —
    // distinguished by whether OUR controller is the one that aborted,
    // since no external caller-provided AbortSignal exists in this API.
    throw controller.signal.aborted ? timeoutError() : networkError();
  } finally {
    clearTimeout(timer);
  }

  return settle<T>(response.ok, response.status, await response.text(), response.headers);
}

// The success and failure contract shared by fetch requests and the XHR upload.
function settle<T>(
  ok: boolean,
  status: number,
  text: string,
  headers: { get(name: string): string | null } | undefined
): T {
  if (ok) {
    // §13 point 6: a 2xx response is never turned into an error solely
    // because its body is empty or unparseable — that's still success,
    // resolving to `undefined`.
    if (text === "") {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return undefined as T;
    }
  }

  // §13 point 7: all non-2xx body normalization goes through the single
  // Problem parser. A malformed non-2xx body stays kind "parse"; the real
  // HTTP status is attached only for kind "http".
  const parsed = parseProblemBody(text);
  const apiError: ApiError = { ...parsed, message: fallbackHttpMessage(status) };
  if (apiError.kind === "http") {
    apiError.status = status;
  }
  const retryAfterSeconds = parseRetryAfterSeconds(headers);
  if (retryAfterSeconds !== undefined) {
    apiError.retryAfterSeconds = retryAfterSeconds;
  }
  throw apiError;
}

async function get<T = unknown>(path: string, options: ApiClientGetOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return request<T>(path, options.cache ? { cache: options.cache } : {}, timeoutMs);
}

// FVS002-T06 — JSON write support, reusing every rule request() already
// enforces. Content-Type is set only when a body is actually sent (no
// unnecessary header on a bodyless POST). No retry, no auth/CSRF header, no
// credentials-mode change, no interceptor system — transport only. Callers
// pass a full /api/... path; this task does not call any auth endpoint
// itself (that remains contract-gated, FVS-002-IMPLEMENTATION-PLAN.md §1).
async function post<T = unknown>(path: string, body?: unknown, options: ApiClientPostOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers: Record<string, string> = { ...options.headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.csrf) {
    // Read fresh at send time, every time — never cached across requests
    // (§5 of the plan: the token happens to stay stable across a refresh,
    // but nothing here depends on that stability to be correct).
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const init: RequestInit = {
    method: "POST",
    ...(hasHeaders ? { headers } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return request<T>(path, init, timeoutMs);
}

// Phase 2 auth/account batch — notifications' confirmed
// `PATCH /api/v1/me/notifications/{id}` is the first endpoint needing PATCH.
// Shares every rule post() already enforces (path assertion, timeout,
// Problem parsing, explicit-opt-in CSRF) — differs only in HTTP method.
async function patch<T = unknown>(path: string, body?: unknown, options: ApiClientRequestOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const init: RequestInit = {
    method: "PATCH",
    ...(hasHeaders ? { headers } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return request<T>(path, init, timeoutMs);
}

// Phase 3 — admin product-image cover selection and reorder are
// confirmed PUT routes (openapi.json: PUT .../images/{image_id}/cover,
// PUT .../images/order), not PATCH — shares every other rule post()/
// patch() already enforce.
async function put<T = unknown>(path: string, body?: unknown, options: ApiClientRequestOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const init: RequestInit = {
    method: "PUT",
    ...(hasHeaders ? { headers } : {}),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return request<T>(path, init, timeoutMs);
}

// Phase 3 — admin product delete: DELETE never carries a JSON body (the
// version lives in the query string, per appendQuery above), but still
// shares every other rule (path assertion, timeout, Problem parsing,
// explicit-opt-in CSRF).
async function del<T = unknown>(path: string, options: ApiClientDeleteOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const init: RequestInit = {
    method: "DELETE",
    ...(hasHeaders ? { headers } : {}),
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  };
  return request<T>(appendQuery(path, options.query), init, timeoutMs);
}

// Phase 3 — admin product-image upload is multipart/form-data. The
// caller builds the FormData (file + optional alt_text); this method
// sends it as-is and deliberately never sets Content-Type itself — the
// browser must supply its own multipart boundary, which it can only do
// when Content-Type is left unset.
function sendForm<T>(
  method: "POST" | "PUT",
  path: string,
  formData: FormData,
  options: ApiClientRequestOptions
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers: Record<string, string> = {};
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }

  const hasHeaders = Object.keys(headers).length > 0;
  const init: RequestInit = { method, ...(hasHeaders ? { headers } : {}), body: formData };
  return request<T>(path, init, timeoutMs);
}

async function postForm<T = unknown>(
  path: string,
  formData: FormData,
  options: ApiClientRequestOptions = {}
): Promise<T> {
  return sendForm<T>("POST", path, formData, options);
}

// The homepage hero image replaces one resource (PUT /api/v1/admin/home/
// hero-image, multipart): the same rules as postForm, method PUT.
async function putForm<T = unknown>(
  path: string,
  formData: FormData,
  options: ApiClientRequestOptions = {}
): Promise<T> {
  return sendForm<T>("PUT", path, formData, options);
}

// A multipart POST that reports upload progress, which fetch cannot do, so
// it uses XMLHttpRequest. Same path, CSRF and response rules as postForm;
// the timeout is longer because a 10 MB image takes a while on slow links.
const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;

export interface ApiClientUploadOptions extends ApiClientRequestOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

async function postFormWithProgress<T = unknown>(
  path: string,
  formData: FormData,
  options: ApiClientUploadOptions = {}
): Promise<T> {
  assertApiPath(path);
  const headers: Record<string, string> = {};
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }
  if (options.signal?.aborted) {
    throw networkError();
  }

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.timeout = options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        options.onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => {
      try {
        const ok = xhr.status >= 200 && xhr.status < 300;
        resolve(settle<T>(ok, xhr.status, xhr.responseText, { get: (name) => xhr.getResponseHeader(name) }));
      } catch (error) {
        reject(error);
      }
    };
    xhr.onerror = () => reject(networkError());
    xhr.onabort = () => reject(networkError());
    xhr.ontimeout = () => reject(timeoutError());
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(formData);
  });
}

// Phase 6B — a binary GET (an admin's private Bring Your Idea image). Same
// path assertion, timeout and Problem parsing as request(); on success it
// returns the bytes plus the server's download filename from
// Content-Disposition (RFC 6266 `filename*` preferred), never a URL.
export interface BinaryResponse {
  blob: Blob;
  filename: string | null;
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // fall through to the ASCII fallback
    }
  }
  const plain = /filename="([^"]*)"/i.exec(header);
  return plain?.[1] ?? null;
}

async function getBlob(path: string, options: ApiClientRequestOptions = {}): Promise<BinaryResponse> {
  assertApiPath(path);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // GET /api/v1/me/export is the one GET that needs X-CSRF-Token.
  const headers: Record<string, string> = {};
  if (options.csrf) {
    const csrfToken = readCsrfToken();
    if (csrfToken === undefined) {
      throw missingCsrfError();
    }
    headers[CSRF_HEADER_NAME] = csrfToken;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(path, {
        signal: controller.signal,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      });
    } catch {
      throw controller.signal.aborted ? timeoutError() : networkError();
    }
    if (response.ok) {
      return {
        blob: await response.blob(),
        filename: filenameFromDisposition(response.headers.get("Content-Disposition")),
      };
    }
    const parsed = parseProblemBody(await response.text());
    const apiError: ApiError = { ...parsed, message: fallbackHttpMessage(response.status) };
    if (apiError.kind === "http") {
      apiError.status = response.status;
    }
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
    if (retryAfterSeconds !== undefined) {
      apiError.retryAfterSeconds = retryAfterSeconds;
    }
    throw apiError;
  } finally {
    clearTimeout(timer);
  }
}

export const apiClient = { get, post, patch, put, del, postForm, putForm, postFormWithProgress, getBlob };
