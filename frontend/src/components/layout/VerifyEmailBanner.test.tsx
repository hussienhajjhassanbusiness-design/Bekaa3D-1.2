import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { useAuth, type AuthContextValue } from "@/lib/auth/AuthProvider";
import { VerifyEmailBanner, VERIFY_EMAIL_BANNER_TEXT } from "./VerifyEmailBanner";

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));
const mockedUseAuth = vi.mocked(useAuth);

let mockPathname = "/shop/dragon";
vi.mock("next/navigation", () => ({ usePathname: () => mockPathname }));

function as(emailVerified: boolean | null) {
  const user =
    emailVerified === null
      ? null
      : {
          id: "u-1",
          email: "ada@example.com",
          role: "customer" as const,
          emailVerified,
          emailVerifiedAt: null,
          createdAt: "2026-01-01T00:00:00Z",
        };
  mockedUseAuth.mockReturnValue({
    user,
    isAuthenticated: user !== null,
    isLoading: false,
    isError: false,
    logout: vi.fn(),
  } as unknown as AuthContextValue);
}

beforeEach(() => {
  mockPathname = "/shop/dragon";
});

describe("VerifyEmailBanner", () => {
  it("tells a signed-in, unverified customer once, with the resend link", () => {
    as(false);
    render(<VerifyEmailBanner />);
    expect(screen.getByText(VERIFY_EMAIL_BANNER_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Resend the verification email" })).toHaveAttribute(
      "href",
      "/verify-email/resend"
    );
  });

  it("says nothing to a verified customer or a visitor", () => {
    as(true);
    const { container, unmount } = render(<VerifyEmailBanner />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    as(null);
    expect(render(<VerifyEmailBanner />).container).toBeEmptyDOMElement();
  });

  it("stays off the verification pages themselves", () => {
    as(false);
    mockPathname = "/verify-email/resend";
    const { container } = render(<VerifyEmailBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});
