import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import AdminNewProductPage from "./page";
import { useAdminProductCreate } from "@/lib/admin/products/useAdminProductMutations";
import { useProductFormReferenceData } from "@/lib/admin/products/useProductFormReferenceData";
import { productImagesAdminApi } from "@/lib/admin/products/productImagesAdminApi";
import { productsAdminApi } from "@/lib/admin/products/productsAdminApi";

const mockPush = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
vi.mock("@/lib/admin/products/useAdminProductMutations", () => ({ useAdminProductCreate: vi.fn() }));
vi.mock("@/lib/admin/products/useProductFormReferenceData", () => ({ useProductFormReferenceData: vi.fn() }));
vi.mock("@/lib/admin/products/productImagesAdminApi", () => ({
  productImagesAdminApi: { uploadImageWithProgress: vi.fn(), reorder: vi.fn(), setCover: vi.fn() },
}));
vi.mock("@/lib/admin/products/productsAdminApi", () => ({
  productsAdminApi: { getProduct: vi.fn() },
  productsAdminKeys: { root: ["admin", "products"] },
}));
const images = vi.mocked(productImagesAdminApi);
const products = vi.mocked(productsAdminApi);

// The server's live gallery, as the hook reads it before reordering.
function liveImages(...ids: string[]) {
  products.getProduct.mockResolvedValue({ images: ids.map((id, i) => ({ id, sort_order: i })) } as never);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AdminNewProductPage />
    </QueryClientProvider>
  );
}

function png(name: string): File {
  return new File(["x"], name, { type: "image/png" });
}

function uploaded(id: string, isCover: boolean) {
  return { id, is_cover: isCover } as never;
}

const mockedUseAdminProductCreate = vi.mocked(useAdminProductCreate);
const mockedUseProductFormReferenceData = vi.mocked(useProductFormReferenceData);

beforeEach(() => {
  URL.createObjectURL = vi.fn((file: Blob) => `blob:${(file as File).name}`);
  URL.revokeObjectURL = vi.fn();
  images.uploadImageWithProgress.mockReset();
  images.reorder.mockReset().mockResolvedValue([]);
  images.setCover.mockReset().mockResolvedValue({} as never);
  products.getProduct.mockReset();
  mockPush.mockReset();
  mockedUseAdminProductCreate.mockReset();
  mockedUseProductFormReferenceData.mockReset();
  mockedUseProductFormReferenceData.mockReturnValue({
    categories: [{ id: "cat1", name: "Toys" }],
    materials: [{ id: "mat1", name: "PLA" }],
    colours: [{ id: "col1", name: "Red" }],
    isLoading: false,
  });
});

async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Name"), "Moon Lamp");
  await user.type(screen.getByLabelText("Slug"), "moon-lamp");
  await user.selectOptions(screen.getByLabelText("Category"), "cat1");
  await user.type(screen.getByLabelText(/price/i), "18.00");
  await user.type(screen.getByLabelText("Production lead time (days)"), "2");
  await user.type(screen.getByLabelText("Batch size"), "2");
  await user.type(screen.getByLabelText("Max quantity per order line"), "5");
}

describe("AdminNewProductPage", () => {
  it("blocks submission and shows field errors when required fields are missing", async () => {
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync: vi.fn(), isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: /create product/i }));

    expect(screen.getByText("Name is required.")).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("flags each empty physical field itself, not the filled lead time, and sends once they are filled", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p3" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText("Name"), "Moon Lamp");
    await user.type(screen.getByLabelText("Slug"), "moon-lamp");
    await user.selectOptions(screen.getByLabelText("Category"), "cat1");
    await user.type(screen.getByLabelText(/price/i), "18.00");
    await user.type(screen.getByLabelText("Production lead time (days)"), "2");
    await user.click(screen.getByRole("button", { name: /create product/i }));

    expect(screen.getByLabelText("Production lead time (days)")).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Batch size")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Max quantity per order line")).toHaveAttribute("aria-invalid", "true");
    expect(mutateAsync).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Batch size"), "2");
    await user.type(screen.getByLabelText("Max quantity per order line"), "5");
    await user.click(screen.getByRole("button", { name: /create product/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ batch_size: 2, max_quantity_per_line: 5 });
  });

  it("creates a physical product with cents-safe pricing and navigates to its edit page", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p1" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /create product/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const body = mutateAsync.mock.calls[0]![0] as Record<string, unknown>;
    expect(body.price).toEqual({ amount_cents: 1800, currency: "USD" });
    expect(body.type).toBe("physical");

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/admin/products/p1/edit"));
  });

  it("never sends physical-only fields when creating an STL product", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p2" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/digital file/i));
    await user.type(screen.getByLabelText("Name"), "Dragon STL");
    await user.type(screen.getByLabelText("Slug"), "dragon-stl");
    await user.selectOptions(screen.getByLabelText("Category"), "cat1");
    await user.type(screen.getByLabelText(/price/i), "7.00");
    await user.click(screen.getByRole("button", { name: /create product/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const body = mutateAsync.mock.calls[0]![0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("purchase_mode");
    expect(body).not.toHaveProperty("dimensions");
  });

  it("shows a SLUG_CONFLICT error inline on the slug field, not a generic banner", async () => {
    const mutateAsync = vi.fn().mockRejectedValue({ kind: "http", status: 409, code: "SLUG_CONFLICT", message: "x", raw: undefined });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /create product/i }));

    expect(await screen.findByText("That slug is already in use by another live product.")).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("refuses a video link off the allowlist before sending, and sends a good one", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p4", name: "Moon Lamp" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.type(screen.getByLabelText(/video link/i), "https://evil.example/watch?v=dQw4w9WgXcQ");
    await user.click(screen.getByRole("button", { name: /create product/i }));
    expect(screen.getByLabelText(/video link/i)).toHaveAttribute("aria-invalid", "true");
    expect(mutateAsync).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/video link/i));
    await user.type(screen.getByLabelText(/video link/i), " https://youtu.be/dQw4w9WgXcQ ");
    await user.click(screen.getByRole("button", { name: /create product/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ video_url: "https://youtu.be/dQw4w9WgXcQ" });
  });

  it("uploads chosen images after creating, then applies the chosen order and cover", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p5", name: "Moon Lamp" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    images.uploadImageWithProgress.mockImplementation(async (_id, file, options) => {
      options?.onProgress?.(50);
      return file.name === "a.png" ? uploaded("img-a", true) : uploaded(`img-${file.name[0]}`, false);
    });
    liveImages("img-a", "img-c", "img-b");
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.upload(screen.getByLabelText("Choose images"), [png("a.png"), png("b.png"), png("c.png")]);
    await user.click(screen.getByRole("button", { name: "Move c.png up" }));
    await user.click(screen.getByRole("button", { name: "Set b.png as cover" }));
    expect(images.uploadImageWithProgress).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /create product/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/admin/products/p5/edit"));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(images.uploadImageWithProgress.mock.calls.map(([id, file]) => [id, file.name])).toEqual([
      ["p5", "a.png"],
      ["p5", "c.png"],
      ["p5", "b.png"],
    ]);
    expect(images.reorder).toHaveBeenCalledWith("p5", ["img-a", "img-c", "img-b"]);
    expect(images.setCover).toHaveBeenCalledWith("p5", "img-b");
  });

  it("names a failed upload with a Retry, keeps the product, and finishes once the retry works", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p6", name: "Moon Lamp" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    images.uploadImageWithProgress
      .mockResolvedValueOnce(uploaded("img-a", true))
      .mockRejectedValueOnce({ kind: "network", message: "x", raw: undefined })
      .mockResolvedValueOnce(uploaded("img-b", false));
    liveImages("img-a", "img-b");
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.upload(screen.getByLabelText("Choose images"), [png("a.png"), png("b.png")]);
    await user.click(screen.getByRole("button", { name: /create product/i }));

    const retry = await screen.findByRole("button", { name: "Retry b.png" });
    const failedRow = retry.closest("li")!;
    expect(within(failedRow).getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Product created.")).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();

    await user.click(retry);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/admin/products/p6/edit"));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(images.reorder).toHaveBeenCalledWith("p6", ["img-a", "img-b"]);
    expect(images.setCover).not.toHaveBeenCalled();
  });

  it("can continue without a file that keeps failing", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p7", name: "Moon Lamp" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    images.uploadImageWithProgress
      .mockRejectedValueOnce({ kind: "http", status: 422, code: "UPLOAD_REJECTED", message: "x", raw: undefined })
      .mockResolvedValueOnce(uploaded("img-b", true));
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.upload(screen.getByLabelText("Choose images"), [png("a.png"), png("b.png")]);
    await user.click(screen.getByRole("button", { name: /create product/i }));

    await user.click(await screen.findByRole("button", { name: "Continue without failed images" }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/admin/products/p7/edit"));
    expect(images.reorder).not.toHaveBeenCalled();
    expect(images.setCover).not.toHaveBeenCalled();
  });

  it("keeps an image the server stored after the client gave up on it, so the reorder still names every image", async () => {
    const mutateAsync = vi.fn().mockResolvedValue({ id: "p8", name: "Moon Lamp" });
    mockedUseAdminProductCreate.mockReturnValue({ mutateAsync, isPending: false } as never);
    images.uploadImageWithProgress
      .mockResolvedValueOnce(uploaded("img-a", true))
      .mockRejectedValueOnce({ kind: "timeout", message: "x", raw: undefined })
      .mockResolvedValueOnce(uploaded("img-c", false));
    liveImages("img-a", "img-b-stored", "img-c");
    const user = userEvent.setup();
    renderPage();

    await fillRequiredFields(user);
    await user.upload(screen.getByLabelText("Choose images"), [png("a.png"), png("b.png"), png("c.png")]);
    await user.click(screen.getByRole("button", { name: /create product/i }));
    await user.click(await screen.findByRole("button", { name: "Continue without failed images" }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/admin/products/p8/edit"));
    expect(images.reorder).toHaveBeenCalledWith("p8", ["img-a", "img-c", "img-b-stored"]);
  });
});
