import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import PrivacyPage, { metadata } from "./page";
import { LEGAL_PLACEHOLDER_NOTICE, LEGAL_SECTION_PLACEHOLDER } from "@/components/legal/LegalPage";

describe("PrivacyPage (/privacy)", () => {
  it("renders its heading and is clearly marked as placeholder text", () => {
    render(<PrivacyPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(LEGAL_PLACEHOLDER_NOTICE);
    const sections = screen.getAllByRole("heading", { level: 2 });
    expect(sections.length).toBeGreaterThan(0);
    expect(screen.getAllByText(LEGAL_SECTION_PLACEHOLDER)).toHaveLength(sections.length);
  });

  it("names the page and keeps the placeholder out of search results", () => {
    expect(metadata.title).toMatch(/privacy/i);
    expect(metadata.robots).toMatchObject({ index: false });
  });
});
