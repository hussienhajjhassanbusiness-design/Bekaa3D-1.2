import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProductVideo } from "./ProductVideo";
import { isAllowedVideoLink, safeVideoEmbedUrl } from "@/lib/catalog/productVideo";

describe("ProductVideo (ADR-059)", () => {
  it.each([
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    "https://player.vimeo.com/video/76979871?h=a1b2c3d4e5&dnt=1",
  ])("embeds %s as a lazy, sandboxed, titled iframe", (embedUrl) => {
    render(<ProductVideo embedUrl={embedUrl} productName="Dragon" />);
    const frame = screen.getByTitle("Dragon video");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame).toHaveAttribute("src", embedUrl);
    expect(frame).toHaveAttribute("loading", "lazy");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation");
  });

  it.each([
    null,
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://evil.example/embed",
    "javascript:alert(1)",
    "https://user@player.vimeo.com/video/1",
  ])("renders nothing for %s", (embedUrl) => {
    const { container } = render(<ProductVideo embedUrl={embedUrl} productName="Dragon" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("video link helpers", () => {
  it("keeps only player URLs on the two CSP-allowed origins", () => {
    expect(safeVideoEmbedUrl("https://player.vimeo.com/video/1?dnt=1")).toBe("https://player.vimeo.com/video/1?dnt=1");
    expect(safeVideoEmbedUrl("http://www.youtube-nocookie.com/embed/x")).toBeNull();
    expect(safeVideoEmbedUrl("not a url")).toBeNull();
  });

  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", true],
    ["https://youtu.be/dQw4w9WgXcQ", true],
    ["https://vimeo.com/1", true],
    ["http://vimeo.com/1", false],
    ["https://vimeo.com.evil.example/1", false],
    ["youtube.com/watch?v=x", false],
  ])("treats %s as an allowed admin link: %s", (raw, allowed) => {
    expect(isAllowedVideoLink(raw)).toBe(allowed);
  });
});
