import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Register from "./page";
import { useRegister } from "@/lib/auth/useRegister";
import { useAuthProviders } from "@/lib/auth/useAuthProviders";
import { FAKE_CAPTCHA_TOKEN, fakeCaptcha, resetFakeCaptcha } from "@/test/fakeCaptchaWidget";

// FVS002-T08 — mocks useRegister (the hook, not apiClient/fetch), matching
// BackendUnreachableBanner.test.tsx's own precedent of mocking the owning
// hook for a page/component-level test. useRegister's own apiClient wiring
// is already proven by useRegister.test.ts; this file tests the page's
// validation/UX/enumeration-safety/error-handling behavior given each of
// that hook's real return shapes.
vi.mock("@/lib/auth/useRegister", () => ({
  useRegister: vi.fn(),
}));

vi.mock("@/components/forms/CaptchaWidget", async () => {
  const fake = await import("@/test/fakeCaptchaWidget");
  return { CaptchaWidget: fake.FakeCaptchaWidget };
});

const mockedUseRegister = vi.mocked(useRegister);

// VS-051 — whether Continue with Google is offered (useAuthProviders.test.ts proves the fetch).
vi.mock("@/lib/auth/useAuthProviders", () => ({ useAuthProviders: vi.fn() }));
const mockedUseAuthProviders = vi.mocked(useAuthProviders);

let mockSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => mockSearchParams }));

function networkError() {
  return { kind: "network" as const, message: "We couldn't reach the server.", raw: undefined };
}

function httpError(status: number) {
  return { kind: "http" as const, status, message: "Something went wrong. Please try again.", raw: { status } };
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/email/i), "ada@example.com");
  await user.type(screen.getByLabelText(/password/i), "correct-horse-battery");
}

beforeEach(() => {
  mockedUseRegister.mockReset();
  mockedUseAuthProviders.mockReturnValue({ google: false });
  resetFakeCaptcha();
  mockSearchParams = new URLSearchParams();
  window.localStorage.clear();
});

describe("Register (/register)", () => {
  it("remembers the return path for after email verification, and passes it to Log in", async () => {
    const user = userEvent.setup();
    mockSearchParams = new URLSearchParams("returnTo=%2Fshop%2Fdragon");
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}) } as never);
    render(<Register />);

    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login?returnTo=%2Fshop%2Fdragon");
    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.type(screen.getByLabelText(/password/i), "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByText(/check your email/i);
    expect(window.localStorage.getItem("bekaa3d.pendingReturnTo")).toBe("/shop/dragon");
  });

  it("ignores an unsafe return path", async () => {
    const user = userEvent.setup();
    mockSearchParams = new URLSearchParams("returnTo=https%3A%2F%2Fevil.example");
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}) } as never);
    render(<Register />);

    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.type(screen.getByLabelText(/password/i), "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByText(/check your email/i);
    expect(window.localStorage.getItem("bekaa3d.pendingReturnTo")).toBeNull();
  });

  it("renders labeled email and password fields and a submit button", () => {
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn() } as never);
    render(<Register />);

    expect(screen.getByRole("heading", { name: /create your account/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create account/i })).toBeInTheDocument();
  });

  it("the primary submit CTA is full-width, per the plan's mobile/desktop full-width-CTA requirement", () => {
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn() } as never);
    render(<Register />);

    expect(screen.getByRole("button", { name: /create account/i })).toHaveClass("w-full");
  });

  it("submits the exact { email, password, captcha_token } body on a valid submit, preserving email case/content verbatim", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/email/i), "Ada.Lovelace@Example.com");
    await user.type(screen.getByLabelText(/password/i), "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      email: "Ada.Lovelace@Example.com",
      password: "correct-horse-battery",
      captcha_token: FAKE_CAPTCHA_TOKEN,
    }));
  });

  it("does not trim surrounding whitespace from the password before submitting", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.click(screen.getByLabelText(/password/i));
    await user.paste(" correct horse battery ");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: " correct horse battery ",
      captcha_token: FAKE_CAPTCHA_TOKEN,
    }));
  });

  it("rejects an empty/malformed email client-side without calling the mutation", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn();
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/password/i), "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByRole("status");
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("rejects a password shorter than 8 Unicode code points without calling the mutation", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn();
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.type(screen.getByLabelText(/password/i), "short1");
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByRole("status");
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("rejects a password longer than 256 Unicode code points without calling the mutation", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn();
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.type(screen.getByLabelText(/password/i), "a".repeat(257));
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByRole("status");
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("counts password length by Unicode code points, not UTF-16 code units — accepts 8 astral-plane characters as long enough", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    const eightSurrogatePairCharacters = "\u{1F600}".repeat(8); // 8 code points, 16 UTF-16 code units
    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.click(screen.getByLabelText(/password/i));
    await user.paste(eightSurrogatePairCharacters);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: eightSurrogatePairCharacters,
      captcha_token: FAKE_CAPTCHA_TOKEN,
    }));
  });

  it("rejects a password containing a control character without calling the mutation", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn();
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await user.type(screen.getByLabelText(/email/i), "ada@example.com");
    await user.click(screen.getByLabelText(/password/i));
    const bellControlCharacter = String.fromCharCode(7); // BEL (0x07), a C0 control character
    await user.paste(`password1${bellControlCharacter}`);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByRole("status");
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("enforces no complexity rule — an all-lowercase, no-digit password of sufficient length is accepted", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  });

  it("shows the enumeration-safe success state after a successful submit", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
  });

  it("Batch 4: the success card links to the existing resend-verification route", async () => {
    const user = userEvent.setup();
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}) } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByText(/check your email/i);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /request a new link/i })).toHaveAttribute("href", "/verify-email/resend");
  });

  it("Batch 4: the form keeps only email + password (no Stitch-only fields) and links to /login", () => {
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn() } as never);
    render(<Register />);

    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("link", { name: /log in/i })).toHaveAttribute("href", "/login");
  });

  it("moves focus to the success heading after a successful submit, so it never silently lands on <body>", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue({ message: "check your email" });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByText(/check your email/i);
    await waitFor(() => expect(screen.getByRole("heading", { name: /create your account/i })).toHaveFocus());
  });

  it("renders identical success copy whether the backend implies a new or an existing account (enumeration safety)", async () => {
    const user = userEvent.setup();

    const mutateAsyncNew = vi.fn().mockResolvedValue({ message: "a brand new account was created" });
    mockedUseRegister.mockReturnValue({ mutateAsync: mutateAsyncNew } as never);
    const { unmount } = render(<Register />);
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));
    const newAccountCopy = (await screen.findByText(/check your email/i)).textContent;
    unmount();

    const mutateAsyncExisting = vi.fn().mockResolvedValue({ message: "this email is already registered" });
    mockedUseRegister.mockReturnValue({ mutateAsync: mutateAsyncExisting } as never);
    render(<Register />);
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));
    const existingAccountCopy = (await screen.findByText(/check your email/i)).textContent;

    expect(newAccountCopy).toBe(existingAccountCopy);
    expect(newAccountCopy).not.toMatch(/already registered/i);
  });

  // DEPLOY-production-plan.md §8: each failure kind has its own frontend-owned
  // copy, with the status or problem code as a reference, never backend text.
  async function submitAndReadAlert(rejection: unknown) {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockRejectedValue(rejection);
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    return screen.findByRole("alert");
  }

  it("says the server could not be reached on a network failure", async () => {
    const alert = await submitAndReadAlert(networkError());
    expect(alert).toHaveTextContent("We couldn't reach the server. Check your connection and try again.");
  });

  it("says the server took too long on a timeout", async () => {
    const alert = await submitAndReadAlert({ kind: "timeout", message: "timeout", raw: undefined });
    expect(alert).toHaveTextContent("The server took too long to respond. Please try again.");
  });

  it("names the status on a 5xx without a problem code (e.g. a proxy's 502)", async () => {
    const alert = await submitAndReadAlert(httpError(502));
    expect(alert).toHaveTextContent("The server had a problem (error 502). Please try again in a few minutes.");
  });

  it("names the problem code on a 5xx that carries one", async () => {
    const alert = await submitAndReadAlert({ ...httpError(500), code: "INTERNAL_ERROR" });
    expect(alert).toHaveTextContent("The server had a problem (INTERNAL_ERROR).");
  });

  it("names the status on another 4xx without a problem code, never ApiError.raw", async () => {
    const alert = await submitAndReadAlert(httpError(400));
    expect(alert).toHaveTextContent("Registration failed (error 400). Please check your details and try again.");
  });

  it("names the problem code on another 4xx", async () => {
    const alert = await submitAndReadAlert({ ...httpError(413), code: "PAYLOAD_TOO_LARGE" });
    expect(alert).toHaveTextContent("Registration failed (PAYLOAD_TOO_LARGE).");
  });

  it("never shows a problem code outside the UPPER_SNAKE_CASE shape; falls back to the status", async () => {
    const alert = await submitAndReadAlert({ ...httpError(400), code: "<b>RAW backend text</b>" });
    expect(alert).toHaveTextContent("Registration failed (error 400).");
    expect(alert).not.toHaveTextContent(/RAW backend text/);
  });

  it("says the response was unreadable on a parse failure", async () => {
    const alert = await submitAndReadAlert({ kind: "parse", message: "parse", raw: "<html>" });
    expect(alert).toHaveTextContent("The server sent a response we couldn't read.");
  });

  it("keeps a generic message, marked unexpected, for anything that is not an ApiError", async () => {
    const alert = await submitAndReadAlert(new TypeError("SECRET_INTERNAL_MESSAGE"));
    expect(alert).toHaveTextContent("Something went wrong (unexpected error). Please reload the page and try again.");
    expect(alert).not.toHaveTextContent(/SECRET_INTERNAL_MESSAGE/);
  });

  it("shows a safe rate-limit alert on a 429, without fabricating a countdown", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockRejectedValue(httpError(429));
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/too many|try again/i);
  });

  it("prevents a rapid double submission from firing the mutation twice", async () => {
    const user = userEvent.setup();
    let resolveMutate!: (value: { message: string }) => void;
    const mutateAsync = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveMutate = resolve;
        })
    );
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    const submitButton = screen.getByRole("button", { name: /create account/i });
    await user.click(submitButton);
    await user.click(submitButton);

    resolveMutate({ message: "check your email" });
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
  });

  it("never renders ApiError.raw content anywhere on a failure", async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockRejectedValue({
      kind: "http",
      status: 400,
      message: "Something went wrong. Please try again.",
      raw: { type: "https://example.com/probs/validation", title: "SECRET_RAW_DIAGNOSTIC_TEXT" },
    });
    mockedUseRegister.mockReturnValue({ mutateAsync } as never);
    render(<Register />);

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: /create account/i }));

    await screen.findByRole("alert");
    expect(screen.queryByText(/SECRET_RAW_DIAGNOSTIC_TEXT/)).toBeNull();
  });

  describe("captcha (current backend contract: captcha_token required)", () => {
    function captchaHttpError(status: number, code?: string, extra: Record<string, unknown> = {}) {
      return {
        kind: "http" as const,
        status,
        code,
        message: "Something went wrong. Please try again.",
        detail: "RAW_BACKEND_DETAIL_TEXT",
        raw: { detail: "RAW_BACKEND_DETAIL_TEXT" },
        ...extra,
      };
    }

    it("renders the captcha widget inside the form", () => {
      mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn() } as never);
      render(<Register />);
      expect(screen.getByTestId("captcha-widget")).toBeInTheDocument();
    });

    it("does not submit and asks the user to complete verification when no token was issued", async () => {
      fakeCaptcha.autoIssue = false;
      const user = userEvent.setup();
      const mutateAsync = vi.fn();
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(/complete the verification/i);
      expect(mutateAsync).not.toHaveBeenCalled();
    });

    it("on 400 CAPTCHA_INVALID shows safe captcha copy and resets the widget for a fresh token", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi.fn().mockRejectedValue(captchaHttpError(400, "CAPTCHA_INVALID"));
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/verification check expired or failed/i);
      expect(screen.queryByText(/RAW_BACKEND_DETAIL_TEXT/)).toBeNull();
      expect(fakeCaptcha.resetCount).toBe(1);
    });

    it("on 503 shows safe 'verification unavailable' copy", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi
        .fn()
        .mockRejectedValue(captchaHttpError(503, "SERVICE_UNAVAILABLE", { retryAfterSeconds: 30 }));
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(/temporarily unavailable/i);
      expect(screen.queryByText(/RAW_BACKEND_DETAIL_TEXT/)).toBeNull();
    });

    it("on 422 for body.captcha_token shows safe captcha copy, never the raw msg", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi.fn().mockRejectedValue(
        captchaHttpError(422, "VALIDATION_ERROR", {
          errors: [{ loc: ["body", "captcha_token"], msg: "RAW_PYDANTIC_MSG", type: "missing" }],
        })
      );
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent(/complete the verification/i);
      expect(screen.queryByText(/RAW_PYDANTIC_MSG/)).toBeNull();
    });

    it("on a 422 for body.email names the field with frontend-owned copy, never the raw msg", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi.fn().mockRejectedValue(
        captchaHttpError(422, "VALIDATION_ERROR", {
          errors: [{ loc: ["body", "email"], msg: "RAW_PYDANTIC_MSG", type: "value_error" }],
        })
      );
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent("Email: Enter a valid value.");
      expect(screen.queryByText(/RAW_PYDANTIC_MSG/)).toBeNull();
    });

    it("on a 422 for an unknown field shows the problem code, never the raw msg", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi.fn().mockRejectedValue(
        captchaHttpError(422, "VALIDATION_ERROR", {
          errors: [{ loc: ["body"], msg: "RAW_PYDANTIC_MSG", type: "json_invalid" }],
        })
      );
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByRole("alert")).toHaveTextContent("Registration failed (VALIDATION_ERROR).");
      expect(screen.queryByText(/RAW_PYDANTIC_MSG/)).toBeNull();
    });

    it("resubmits with a fresh token after a failure (tokens are single-use)", async () => {
      const user = userEvent.setup();
      const mutateAsync = vi
        .fn()
        .mockRejectedValueOnce(captchaHttpError(400, "CAPTCHA_INVALID"))
        .mockResolvedValueOnce({ message: "ok" });
      mockedUseRegister.mockReturnValue({ mutateAsync } as never);
      render(<Register />);

      await fillValidForm(user);
      await user.click(screen.getByRole("button", { name: /create account/i }));
      await screen.findByRole("alert");
      await user.click(screen.getByRole("button", { name: /create account/i }));

      await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
      expect(mutateAsync.mock.calls[1]?.[0]).toMatchObject({ captcha_token: FAKE_CAPTCHA_TOKEN });
      expect(fakeCaptcha.issueCount).toBeGreaterThanOrEqual(2);
    });
  });
});

describe("Register (/register) - Continue with Google (VS-051)", () => {
  beforeEach(() => {
    mockedUseRegister.mockReturnValue({ mutateAsync: vi.fn() } as never);
  });

  it("offers no Google button when the deployment does not", () => {
    render(<Register />);
    expect(screen.queryByRole("link", { name: /continue with google/i })).not.toBeInTheDocument();
  });

  it("offers the Google button, with no captcha involved, when it is on", () => {
    mockedUseAuthProviders.mockReturnValue({ google: true });
    mockSearchParams = new URLSearchParams("returnTo=%2Fshop%2Fdragon");
    render(<Register />);

    expect(screen.getByRole("link", { name: /continue with google/i })).toHaveAttribute(
      "href",
      "/api/v1/auth/google/start?returnTo=%2Fshop%2Fdragon"
    );
    expect(screen.getByText(/no password needed/i)).toBeInTheDocument();
  });

  it("drops an unsafe return path from the Google link", () => {
    mockedUseAuthProviders.mockReturnValue({ google: true });
    mockSearchParams = new URLSearchParams("returnTo=%2F%2Fevil.example");
    render(<Register />);
    expect(screen.getByRole("link", { name: /continue with google/i })).toHaveAttribute(
      "href",
      "/api/v1/auth/google/start"
    );
  });
});
