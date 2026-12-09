import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/byi/BringYourIdeaForm", () => ({ BringYourIdeaForm: () => null }));

import BringYourIdeaPage from "./page";

describe("/bring-your-idea", () => {
  it("says the no-order promise once and leaves the upload limits to the form's uploader", () => {
    render(<BringYourIdeaPage />);

    expect(screen.getAllByText(/doesn.t place an order or charge you anything/)).toHaveLength(1);
    expect(screen.queryByText(/10 MB/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Reference images" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "What happens next" })).toBeInTheDocument();
  });
});
