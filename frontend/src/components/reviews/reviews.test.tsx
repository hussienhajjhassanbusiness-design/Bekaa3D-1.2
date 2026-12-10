import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api/ApiError";
import { productsApi } from "@/lib/catalog/productsApi";
import type { ProductDetail } from "@/lib/catalog/productTypes";
import { reviewsApi, type MyReviewDTO, type PublicReviewDTO } from "@/lib/reviews/reviewsApi";
import { REVIEW_MESSAGES } from "@/lib/reviews/useReviews";
import { MyReviewsList } from "./MyReviewsList";
import { ProductReviews } from "./ProductReviews";

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));
import { useAuth } from "@/lib/auth/AuthProvider";
const mockedUseAuth = vi.mocked(useAuth);

function viewer(state: "anonymous" | "unverified" | "verified") {
  const user =
    state === "anonymous"
      ? null
      : { id: "u-1", email: "a@b.c", role: "customer", emailVerified: state === "verified", emailVerifiedAt: null, createdAt: "" };
  mockedUseAuth.mockReturnValue({
    user,
    isAuthenticated: user !== null,
    isLoading: false,
    isError: false,
    logout: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>);
}

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function review(overrides: Partial<PublicReviewDTO> = {}): PublicReviewDTO {
  return {
    id: "r-1",
    rating: 4,
    body: "Printed beautifully.",
    is_verified_purchase: true,
    created_at: "2026-11-01T10:00:00Z",
    edited: false,
    ...overrides,
  };
}

function mine(overrides: Partial<MyReviewDTO> = {}): MyReviewDTO {
  return {
    ...review({ id: "r-mine", rating: 3, body: "Mine.", is_verified_purchase: false }),
    product_id: "p-1",
    product_slug: "dragon",
    is_hidden: false,
    ...overrides,
  };
}

afterEach(() => vi.restoreAllMocks());

describe("ProductReviews", () => {
  it("lists reviews with stars and the badge, never an author, and pages with Load more", async () => {
    viewer("anonymous");
    const list = vi
      .spyOn(reviewsApi, "listProductReviews")
      .mockResolvedValueOnce({ items: [review(), review({ id: "r-2", is_verified_purchase: false, body: null, edited: true })], next_cursor: "c2" })
      .mockResolvedValueOnce({ items: [review({ id: "r-3", body: "Third." })], next_cursor: null });
    renderWithQuery(<ProductReviews productId="p-1" slug="dragon" />);

    const section = await screen.findByRole("region", { name: "Reviews" });
    expect(await within(section).findByText("Printed beautifully.")).toBeInTheDocument();
    expect(within(section).getByText("Verified buyer")).toBeInTheDocument();
    expect(within(section).getByText("Customer")).toBeInTheDocument();
    expect(within(section).getByText("(edited)")).toBeInTheDocument();
    expect(within(section).getAllByText("Rated 4 out of 5")).toHaveLength(2);
    expect(within(section).getByRole("link", { name: "Sign in to write a review" })).toHaveAttribute(
      "href",
      "/login?returnTo=%2Fshop%2Fdragon"
    );

    await userEvent.setup().click(within(section).getByRole("button", { name: /load more/i }));
    expect(await within(section).findByText("Third.")).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith("dragon", "c2");
  });

  it("a verified customer writes a review: rating required, then POST with the trimmed text", async () => {
    viewer("verified");
    vi.spyOn(reviewsApi, "listProductReviews").mockResolvedValue({ items: [], next_cursor: null });
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([]);
    const create = vi.spyOn(reviewsApi, "createReview").mockResolvedValue(review());
    renderWithQuery(<ProductReviews productId="p-1" slug="dragon" />);
    const user = userEvent.setup();

    expect(await screen.findByText("No reviews yet.")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Write a review" }));
    await user.click(screen.getByRole("button", { name: "Post review" }));
    expect(screen.getByText(REVIEW_MESSAGES.ratingRequired)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText("5 stars"));
    await user.type(screen.getByLabelText(/Your review/), "  Lovely  ");
    await user.click(screen.getByRole("button", { name: "Post review" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ product_id: "p-1", rating: 5, body: "Lovely" }));
  });

  it("shows the server's refusal (a link in the text) and keeps the form", async () => {
    viewer("verified");
    vi.spyOn(reviewsApi, "listProductReviews").mockResolvedValue({ items: [], next_cursor: null });
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([]);
    vi.spyOn(reviewsApi, "createReview").mockRejectedValue({
      kind: "http",
      status: 422,
      code: "REVIEW_CONTENT_REJECTED",
      message: "x",
      raw: { code: "REVIEW_CONTENT_REJECTED", reason: "link" },
    } satisfies ApiError);
    renderWithQuery(<ProductReviews productId="p-1" slug="dragon" />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Write a review" }));
    await user.click(screen.getByLabelText("4 stars"));
    await user.click(screen.getByRole("button", { name: "Post review" }));
    expect(await screen.findByText(REVIEW_MESSAGES.link)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Post review" })).toBeInTheDocument();
  });

  it("an unverified customer gets no form and no second verify prompt", async () => {
    viewer("unverified");
    vi.spyOn(reviewsApi, "listProductReviews").mockResolvedValue({ items: [], next_cursor: null });
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([]);
    renderWithQuery(<ProductReviews productId="p-1" slug="dragon" />);
    await waitFor(() => expect(reviewsApi.listProductReviews).toHaveBeenCalled());
    expect(screen.queryByText(/verify your email/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Write a review" })).toBeNull();
  });

  it("shows the customer's own review once, with edit (PATCH) and delete behind a confirmation", async () => {
    viewer("verified");
    vi.spyOn(reviewsApi, "listProductReviews").mockResolvedValue({ items: [review(), mine()], next_cursor: null });
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([mine(), mine({ id: "other", product_id: "p-9" })]);
    const update = vi.spyOn(reviewsApi, "updateReview").mockResolvedValue(review());
    const remove = vi.spyOn(reviewsApi, "deleteReview").mockResolvedValue(undefined);
    renderWithQuery(<ProductReviews productId="p-1" slug="dragon" />);
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { name: "Your review" })).toBeInTheDocument();
    expect(screen.getAllByText("Mine.")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Write a review" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.click(screen.getByLabelText("2 stars"));
    await user.clear(screen.getByLabelText(/Your review/));
    await user.click(screen.getByRole("button", { name: "Save review" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("r-mine", { rating: 2, body: null }));

    await user.click(await screen.findByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog");
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Delete review" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("r-mine"));
  });
});

describe("MyReviewsList", () => {
  it("lists my reviews with the product name, flags a hidden one, and names a deleted product", async () => {
    viewer("verified");
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([
      mine(),
      mine({ id: "r-hidden", is_hidden: true, product_id: "p-2", product_slug: "lamp" }),
      mine({ id: "r-gone", product_id: "p-3", product_slug: null }),
    ]);
    vi.spyOn(productsApi, "getProductBySlug").mockImplementation(
      async (slug: string) => ({ name: slug === "dragon" ? "Articulated Dragon" : "Moon Lamp" }) as ProductDetail
    );
    renderWithQuery(<MyReviewsList />);

    expect(await screen.findByRole("heading", { name: "Articulated Dragon" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Moon Lamp" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "A product that's no longer available" })).toBeInTheDocument();
    expect(screen.getByText(/This review has been hidden by our team/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(3);
    expect(screen.getAllByRole("link", { name: "View product" })).toHaveLength(2);
  });

  it("has an empty state", async () => {
    viewer("verified");
    vi.spyOn(reviewsApi, "listAllMyReviews").mockResolvedValue([]);
    renderWithQuery(<MyReviewsList />);
    expect(await screen.findByText("You haven't reviewed any products yet.")).toBeInTheDocument();
  });
});
