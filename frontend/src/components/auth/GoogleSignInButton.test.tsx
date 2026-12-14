import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AuthOrDivider, GoogleSignInButton } from "./GoogleSignInButton";

describe("GoogleSignInButton", () => {
  it("is a link named Continue with Google, to our own start endpoint", () => {
    render(<GoogleSignInButton />);
    const link = screen.getByRole("link", { name: "Continue with Google" });
    expect(link).toHaveAttribute("href", "/api/v1/auth/google/start");
  });

  it("carries a safe return path through to the API", () => {
    render(<GoogleSignInButton returnTo="/checkout" />);
    expect(screen.getByRole("link", { name: "Continue with Google" })).toHaveAttribute(
      "href",
      "/api/v1/auth/google/start?returnTo=%2Fcheckout"
    );
  });

  it("refuses to carry a return path that could leave the site", () => {
    render(<GoogleSignInButton returnTo="//evil.example/steal" />);
    expect(screen.getByRole("link", { name: "Continue with Google" })).toHaveAttribute(
      "href",
      "/api/v1/auth/google/start"
    );
  });

  it("draws Google's mark as decoration, not as part of the name", () => {
    const { container } = render(<GoogleSignInButton />);
    const logo = container.querySelector("svg");
    expect(logo).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll("svg path")).toHaveLength(4);
  });
});

describe("AuthOrDivider", () => {
  it("separates the two ways in", () => {
    render(<AuthOrDivider />);
    expect(screen.getByRole("separator", { name: "or" })).toBeInTheDocument();
  });
});
