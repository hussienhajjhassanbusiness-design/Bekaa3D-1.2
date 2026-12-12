import type { UploadValidationConfig } from "@/components/forms/uploadTypes";

// Mirrors the backend's image rules (docs/product-images.md): JPEG/PNG/WebP,
// 10 MB, 20 per product. UX only; the server stays the real check.
export const PRODUCT_IMAGE_UPLOAD_CONFIG: UploadValidationConfig = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  maxBytes: 10 * 1024 * 1024,
  maxFiles: 20,
};

export const PRODUCT_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";

// Images chosen on the new-product form, held in memory until the product
// exists. Array order is display order; `coverId` names one of them.
export interface PendingImage {
  id: string;
  file: File;
  previewUrl: string;
}

export interface PendingImageSelection {
  items: readonly PendingImage[];
  coverId: string | null;
}

export const EMPTY_PENDING_SELECTION: PendingImageSelection = { items: [], coverId: null };

export function addPendingImages(
  selection: PendingImageSelection,
  added: readonly PendingImage[]
): PendingImageSelection {
  const items = [...selection.items, ...added];
  return { items, coverId: selection.coverId ?? items[0]?.id ?? null };
}

export function removePendingImage(selection: PendingImageSelection, id: string): PendingImageSelection {
  const items = selection.items.filter((item) => item.id !== id);
  const coverId = selection.coverId === id ? (items[0]?.id ?? null) : selection.coverId;
  return { items, coverId };
}

export function movePendingImage(
  selection: PendingImageSelection,
  id: string,
  direction: -1 | 1
): PendingImageSelection {
  const from = selection.items.findIndex((item) => item.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= selection.items.length) return selection;
  const items = [...selection.items];
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved!);
  return { ...selection, items };
}

export function setPendingCover(selection: PendingImageSelection, id: string): PendingImageSelection {
  return selection.items.some((item) => item.id === id) ? { ...selection, coverId: id } : selection;
}

export type PendingUploadStatus = "waiting" | "uploading" | "done" | "failed";

export interface PendingUploadState {
  status: PendingUploadStatus;
  progress: number;
  imageId?: string;
  isCover?: boolean;
  error?: string;
}

export interface GalleryFinishPlan {
  // Every uploaded image in the chosen order, or null when there is nothing to order.
  order: string[] | null;
  // The chosen cover's image id, only when the server did not already make it the cover.
  coverImageId: string | null;
}

// Uploads may finish out of order (a retried file lands last), so the chosen
// order and cover are applied once the uploads are over.
export function planGalleryFinish(
  selection: PendingImageSelection,
  uploads: Readonly<Record<string, PendingUploadState>>
): GalleryFinishPlan {
  const uploaded = selection.items
    .map((item) => ({ item, state: uploads[item.id] }))
    .filter(({ state }) => state?.status === "done" && state.imageId !== undefined);
  const order = uploaded.length > 1 ? uploaded.map(({ state }) => state!.imageId!) : null;
  const cover = uploaded.find(({ item }) => item.id === selection.coverId)?.state;
  const coverImageId = cover && !cover.isCover ? cover.imageId! : null;
  return { order, coverImageId };
}

export function allUploadsDone(
  selection: PendingImageSelection,
  uploads: Readonly<Record<string, PendingUploadState>>
): boolean {
  return selection.items.every((item) => uploads[item.id]?.status === "done");
}
