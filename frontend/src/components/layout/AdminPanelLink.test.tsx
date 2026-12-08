import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { useAuth, type AuthContextValue } from "@/lib/auth/AuthProvider";
import { AdminPanelLink } from "./AdminPanelLink";

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));

const mockedUseAuth = vi.mocked(useAuth);

function signedInAs(role: string | null): AuthContextValue {
  const user =
    role === null
      ? null
      : { id: "u1", email: "a@example.com", role, emailVerified: true, emailVerifiedAt: null, createdAt: "2026-01-01T00:00:00Z" };
  return { user, isAuthenticated: user !== null, isLoading: false, isError: false, logout: vi.fn() };
}

beforeEach(() => {
  mockedUseAuth.mockReset();
});

describe("AdminPanelLink", () => {
  it.each(["bar", "menu", "nav"] as const)("links an administrator to /admin (%s)", (variant) => {
    mockedUseAuth.mockReturnValue(signedInAs("admin"));
    render(<AdminPanelLink variant={variant} />);

    expect(screen.getByRole("link", { name: "Admin panel" })).toHaveAttribute("href", "/admin");
  });

  it.each([["customer"], [null]])("is never shown to a %s visitor", (role) => {
    mockedUseAuth.mockReturnValue(signedInAs(role));
    const { container } = render(
      <>
        <AdminPanelLink variant="bar" />
        <AdminPanelLink variant="menu" />
        <AdminPanelLink variant="nav" />
      </>
    );

    expect(container).toBeEmptyDOMElement();
  });
});
