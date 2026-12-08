import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { AccountLayout } from "./AccountLayout";
import { useAuth, type AuthContextValue } from "@/lib/auth/AuthProvider";
import type { SafeUser } from "@/lib/auth/authSession";

// FVS-006-IMPLEMENTATION-PLAN.md T02 — AccountLayout composes the existing
// ProtectedRoute (never a second, duplicated boundary) and renders the
// nav/content shell only once ProtectedRoute actually lets children
// through. Mocks useAuth directly, same precedent as
// ProtectedRoute.test.tsx — ProtectedRoute's own redirect/loading/error
// behavior is proven there, not re-proven here.

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));
const mockedUseAuth = vi.mocked(useAuth);

let mockPathname = "/account/profile";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(),
}));

function authState(overrides: Partial<AuthContextValue>): AuthContextValue {
  return {
    user: null,
    isAuthenticated: false,
    isLoading: false,
    isError: false,
    logout: vi.fn(),
    ...overrides,
  };
}

const STUB_USER: SafeUser = {
  id: "u-1",
  email: "ada@example.com",
  role: "customer",
  emailVerified: true,
  emailVerifiedAt: null,
  createdAt: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  mockedUseAuth.mockReset();
  mockPathname = "/account/profile";
});

describe("AccountLayout", () => {
  it("renders an accessible nav and the content region once authenticated", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div data-testid="page-content">profile content</div>
      </AccountLayout>
    );

    expect(screen.getByRole("navigation", { name: "Account" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Account content" })).toBeInTheDocument();
    expect(screen.getByTestId("page-content")).toBeInTheDocument();
  });

  it("renders exactly the registered nav items — Profile, Orders, Offers, Wishlist, My STL files, Reviews, Addresses and Notifications", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    const nav = screen.getByRole("navigation", { name: "Account" });
    const links = nav.querySelectorAll("a");
    expect(links).toHaveLength(8);
    expect(links[0]).toHaveTextContent("Profile");
    expect(links[0]).toHaveAttribute("href", "/account/profile");
    expect(links[1]).toHaveTextContent("Orders");
    expect(links[1]).toHaveAttribute("href", "/account/orders");
    expect(links[2]).toHaveTextContent("Offers");
    expect(links[2]).toHaveAttribute("href", "/account/offers");
    expect(links[3]).toHaveTextContent("Wishlist");
    expect(links[3]).toHaveAttribute("href", "/account/wishlist");
    expect(links[4]).toHaveTextContent("My digital files");
    expect(links[4]).toHaveAttribute("href", "/account/stl-files");
    expect(links[5]).toHaveTextContent("Reviews");
    expect(links[5]).toHaveAttribute("href", "/account/reviews");
    expect(links[6]).toHaveTextContent("Addresses");
    expect(links[6]).toHaveAttribute("href", "/account/addresses");
    expect(links[7]).toHaveTextContent("Notifications");
    expect(links[7]).toHaveAttribute("href", "/account/notifications");
  });

  it("mounts the shared Log out control for a signed-in user (Phase 5A defect 7)", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    expect(screen.getAllByRole("button", { name: "Log out" })).toHaveLength(1);
  });

  it("marks the active route with aria-current='page'", () => {
    mockPathname = "/account/profile";
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    expect(screen.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
  });

  it("does not mark an inactive route as the active one", () => {
    mockPathname = "/account/orders";
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    expect(screen.getByRole("link", { name: "Profile" })).not.toHaveAttribute("aria-current");
  });

  it("keeps Orders active on an order detail page (a sub-route of its section)", () => {
    mockPathname = "/account/orders/0b6f2a52-7f5d-4f3e-9c55-3b8b1f5d2a10";
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    expect(screen.getByRole("link", { name: "Orders" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Profile" })).not.toHaveAttribute("aria-current");
  });

  it("never creates a second <main> landmark", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    expect(document.querySelectorAll("main")).toHaveLength(0);
  });

  it("renders only the loading state (no nav/content) while auth is loading — delegated to ProtectedRoute", () => {
    mockedUseAuth.mockReturnValue(authState({ isLoading: true }));
    render(
      <AccountLayout>
        <div data-testid="page-content">content</div>
      </AccountLayout>
    );

    expect(screen.queryByRole("navigation", { name: "Account" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("page-content")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("renders nothing while anonymous — delegated to ProtectedRoute's redirect", () => {
    mockedUseAuth.mockReturnValue(authState({}));
    render(
      <AccountLayout>
        <div data-testid="page-content">content</div>
      </AccountLayout>
    );

    expect(screen.queryByRole("navigation", { name: "Account" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("page-content")).not.toBeInTheDocument();
  });

  it("renders the shell anyway when the auth query errors, so the page can show its own retry UI", () => {
    mockedUseAuth.mockReturnValue(authState({ isError: true }));
    render(
      <AccountLayout>
        <div data-testid="page-content">content</div>
      </AccountLayout>
    );

    expect(screen.getByRole("navigation", { name: "Account" })).toBeInTheDocument();
    expect(screen.getByTestId("page-content")).toBeInTheDocument();
  });

  it("keeps link accessible names to the plain labels (icons are decorative) — Batch 5", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    const nav = screen.getByRole("navigation", { name: "Account" });
    for (const label of ["Profile", "Orders", "Offers", "Wishlist", "Addresses", "Notifications"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
    for (const icon of nav.querySelectorAll("svg")) {
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it("keeps Log out inside the Account navigation, after the destinations", () => {
    mockedUseAuth.mockReturnValue(authState({ isAuthenticated: true, user: STUB_USER }));
    render(
      <AccountLayout>
        <div>content</div>
      </AccountLayout>
    );

    const nav = screen.getByRole("navigation", { name: "Account" });
    const controls = Array.from(nav.querySelectorAll("a, button"));
    expect(controls.at(-1)).toHaveTextContent("Log out");
    expect(controls).toHaveLength(9);
  });
});
