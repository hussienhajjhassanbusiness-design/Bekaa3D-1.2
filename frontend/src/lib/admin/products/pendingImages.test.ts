import { describe, it, expect } from "vitest";
import {
  EMPTY_PENDING_SELECTION,
  addPendingImages,
  allUploadsDone,
  movePendingImage,
  planGalleryFinish,
  removePendingImage,
  setPendingCover,
  type PendingImage,
} from "./pendingImages";

function image(id: string): PendingImage {
  return { id, file: new File(["x"], `${id}.png`, { type: "image/png" }), previewUrl: `blob:${id}` };
}

const abc = addPendingImages(EMPTY_PENDING_SELECTION, [image("a"), image("b"), image("c")]);
const ids = (selection: { items: readonly PendingImage[] }) => selection.items.map((item) => item.id);

describe("pending image selection", () => {
  it("makes the first image the cover and keeps a chosen cover when more are added", () => {
    expect(abc.coverId).toBe("a");
    const chosen = setPendingCover(abc, "c");
    expect(addPendingImages(chosen, [image("d")]).coverId).toBe("c");
  });

  it("moves an image one step and ignores moves past either end", () => {
    expect(ids(movePendingImage(abc, "c", -1))).toEqual(["a", "c", "b"]);
    expect(ids(movePendingImage(abc, "a", -1))).toEqual(["a", "b", "c"]);
    expect(ids(movePendingImage(abc, "c", 1))).toEqual(["a", "b", "c"]);
  });

  it("passes the cover to the new first image when the cover is removed", () => {
    expect(removePendingImage(abc, "a")).toMatchObject({ coverId: "b" });
    expect(removePendingImage(setPendingCover(abc, "c"), "a").coverId).toBe("c");
    expect(removePendingImage(addPendingImages(EMPTY_PENDING_SELECTION, [image("a")]), "a").coverId).toBeNull();
  });

  it("refuses a cover that is not in the selection", () => {
    expect(setPendingCover(abc, "zzz")).toBe(abc);
  });
});

describe("planGalleryFinish", () => {
  const done = (imageId: string, isCover = false) => ({ status: "done" as const, progress: 100, imageId, isCover });

  it("orders uploaded images as chosen and sets the chosen cover when the server picked another", () => {
    const selection = setPendingCover(abc, "b");
    const plan = planGalleryFinish(selection, { c: done("3"), a: done("1", true), b: done("2") });
    expect(plan).toEqual({ order: ["1", "2", "3"], coverImageId: "2" });
  });

  it("skips failed files, skips a lone image's reorder and an already-cover cover", () => {
    const plan = planGalleryFinish(abc, { a: done("1", true), b: { status: "failed", progress: 0 } });
    expect(plan).toEqual({ order: null, coverImageId: null });
  });

  it("leaves the server's cover alone when the chosen cover failed", () => {
    const plan = planGalleryFinish(abc, { a: { status: "failed", progress: 0 }, b: done("2", true), c: done("3") });
    expect(plan).toEqual({ order: ["2", "3"], coverImageId: null });
  });

  it("reports all done only when every chosen image uploaded", () => {
    expect(allUploadsDone(abc, { a: done("1"), b: done("2"), c: done("3") })).toBe(true);
    expect(allUploadsDone(abc, { a: done("1"), b: done("2") })).toBe(false);
  });
});
