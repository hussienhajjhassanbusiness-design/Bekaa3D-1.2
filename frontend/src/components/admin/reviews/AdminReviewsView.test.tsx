import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { adminReviewsApi, type AdminReviewDTO } from "@/lib/admin/reviews/adminReviewsApi";
import { AdminReviewsView, REVIEW_MODERATION_MESSAGES } from "./AdminReviewsView";

function review(overrides: Partial<AdminReviewDTO> = {}): AdminReviewDTO {
  return {
    id: "r-1",
    product_id: "p-1",
    product_slug: "dragon",
    user_id: "u-1",
    rating: 4,
    body: "Great print.",
    is_verified_purchase: true,
    badge_shown: true,
    is_hidden: false,
    hidden_at: null,
    edited: false,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<AdminReviewsView />, { wrapper });
}

afterEach(() => vi.restoreAllMocks());

describe("AdminReviewsView", () => {
  it("lists hidden and visible reviews with rating, badges, product link and status", async () => {
    vi.spyOn(adminReviewsApi, "listReviews").mockResolvedValue({
      items: [
        review(),
        review({ id: "r-2", product_slug: null, body: null, rating: 1, is_verified_purchase: false, is_hidden: true, hidden_at: "2026-12-02T09:00:00Z", edited: true }),
      ],
      next_cursor: null,
    });
    renderView();
    expect(await screen.findByText("Great print.")).toBeInTheDocument();
    const [, first, second] = screen.getAllByRole("row");
    expect(within(first!).getByRole("link", { name: "dragon" })).toHaveAttribute("href", "/shop/dragon");
    expect(within(first!).getByLabelText("Rated 4 out of 5")).toBeInTheDocument();
    expect(within(first!).getByText("Verified buyer")).toBeInTheDocument();
    expect(within(first!).getByText("Visible")).toBeInTheDocument();
    expect(within(first!).getByRole("button", { name: "Hide" })).toBeInTheDocument();
    expect(within(second!).getByText("Product no longer listed")).toBeInTheDocument();
    expect(within(second!).getByText("Rating only")).toBeInTheDocument();
    expect(within(second!).getByText("Hidden")).toBeInTheDocument();
    expect(within(second!).getByText("Edited")).toBeInTheDocument();
    expect(within(second!).getByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("filters by status, rating and verified buyer, as the backend's query", async () => {
    const list = vi.spyOn(adminReviewsApi, "listReviews").mockResolvedValue({ items: [], next_cursor: null });
    const user = userEvent.setup();
    renderView();
    expect(await screen.findByText("No reviews match these filters.")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Status"), "hidden");
    await user.selectOptions(screen.getByLabelText("Rating"), "1");
    await user.selectOptions(screen.getByLabelText("Verified buyer"), "no");
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ hidden: true, rating: 1, verified_purchase: false }));
  });

  it("hides after a confirmation, with the optional reason, then refreshes the list", async () => {
    const list = vi
      .spyOn(adminReviewsApi, "listReviews")
      .mockResolvedValueOnce({ items: [review()], next_cursor: null })
      .mockResolvedValue({ items: [review({ is_hidden: true })], next_cursor: null });
    const hide = vi.spyOn(adminReviewsApi, "hideReview").mockResolvedValue(review({ is_hidden: true }));
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole("button", { name: "Hide" }));
    const dialog = screen.getByRole("dialog", { name: "Hide this review?" });
    expect(hide).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/Reason/), "Contains a phone number");
    await user.click(within(dialog).getByRole("button", { name: "Hide review" }));
    await waitFor(() => expect(hide).toHaveBeenCalledWith("r-1", "Contains a phone number"));
    expect(await screen.findByText(/Review hidden/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();
  });

  it("restores a hidden review; a 409 says it already changed and keeps the dialog", async () => {
    vi.spyOn(adminReviewsApi, "listReviews").mockResolvedValue({ items: [review({ is_hidden: true })], next_cursor: null });
    const restore = vi.spyOn(adminReviewsApi, "restoreReview").mockRejectedValue({
      kind: "http",
      status: 409,
      code: "INVALID_STATE_TRANSITION",
      message: "x",
      raw: {},
    });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole("button", { name: "Restore" }));
    const dialog = screen.getByRole("dialog", { name: "Restore this review?" });
    await user.click(within(dialog).getByRole("button", { name: "Restore review" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("r-1", ""));
    expect(await within(dialog).findByText(REVIEW_MODERATION_MESSAGES.conflictVisible)).toBeInTheDocument();
  });
});
