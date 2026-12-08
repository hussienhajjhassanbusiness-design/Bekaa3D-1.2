import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import AboutPage from "./page";

describe("AboutPage", () => {
  it("renders a real heading and static brand copy", () => {
    render(<AboutPage />);

    expect(screen.getByRole("heading", { name: "About Bekaa3D" })).toBeInTheDocument();
    expect(screen.getByText("Engineering-grade 3D Solutions.")).toBeInTheDocument();
  });

  it("promises no choice of material or color", () => {
    render(<AboutPage />);
    expect(document.body).not.toHaveTextContent(/choice of (material|colou?r)/i);
    expect(document.body).not.toHaveTextContent(/Engineered Grade/i);
  });

  it("never fabricates testimonials, customer counts, or review content", () => {
    render(<AboutPage />);

    expect(screen.queryByText(/customers|reviews|testimonial|★/i)).not.toBeInTheDocument();
  });
});
