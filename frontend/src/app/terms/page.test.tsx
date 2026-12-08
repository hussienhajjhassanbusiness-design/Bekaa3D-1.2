import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TermsPage, { metadata } from "./page";
import { CONSENT_COPY } from "@/lib/checkout/checkoutCopy";
import { LEGAL_PLACEHOLDER_NOTICE, LEGAL_SECTION_PLACEHOLDER } from "@/components/legal/LegalPage";

describe("TermsPage (/terms)", () => {
  it("renders its heading and is clearly marked as placeholder text", () => {
    render(<TermsPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Terms of sale" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(LEGAL_PLACEHOLDER_NOTICE);
    const sections = screen.getAllByRole("heading", { level: 2 });
    expect(screen.getAllByText(LEGAL_SECTION_PLACEHOLDER)).toHaveLength(sections.length);
  });

  it("covers the STL final-sale rule checkout asks the customer to accept", () => {
    render(<TermsPage />);

    expect(screen.getByRole("heading", { level: 2, name: "Digital files" })).toBeInTheDocument();
    expect(CONSENT_COPY.digitalFinalSale).toContain("a digital file purchase can't be cancelled or returned");
    expect(screen.getByText(/a digital file purchase can't be cancelled or returned/)).toBeInTheDocument();
  });

  it("names the page and keeps the placeholder out of search results", () => {
    expect(metadata.title).toMatch(/terms/i);
    expect(metadata.robots).toMatchObject({ index: false });
  });
});
