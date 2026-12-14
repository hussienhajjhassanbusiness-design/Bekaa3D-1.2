import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import { productImagesAdminApi } from "./productImagesAdminApi";
import { productsAdminApi, productsAdminKeys } from "./productsAdminApi";
import {
  allUploadsDone,
  planGalleryFinish,
  type PendingImage,
  type PendingImageSelection,
  type PendingUploadState,
} from "./pendingImages";

export interface PendingImageUploads {
  uploads: Readonly<Record<string, PendingUploadState>>;
  isUploading: boolean;
  isFinishing: boolean;
  finishError: string | null;
  start: (productId: string, selection: PendingImageSelection) => void;
  retry: (ids: readonly string[]) => void;
  // Applies order and cover to whatever uploaded, leaving failed files behind.
  finish: () => void;
}

// Uploads the chosen images one at a time, then applies the chosen order and
// cover. A failure never touches the product: it stays created, the file
// waits for a retry.
export function usePendingImageUploads(
  onFinished: (productId: string) => void
): PendingImageUploads {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<Record<string, PendingUploadState>>({});
  const [isUploading, setIsUploading] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const resultsRef = useRef<Record<string, PendingUploadState>>({});
  // Set by start(): the product is created in the same event, before a re-render.
  const productIdRef = useRef<string | null>(null);
  const selectionRef = useRef<PendingImageSelection>({ items: [], coverId: null });
  const busyRef = useRef(false);

  function record(id: string, state: PendingUploadState) {
    resultsRef.current = { ...resultsRef.current, [id]: state };
    setUploads(resultsRef.current);
  }

  async function uploadOne(id: string, item: PendingImage) {
    record(id, { status: "uploading", progress: 0 });
    try {
      const image = await productImagesAdminApi.uploadImageWithProgress(productIdRef.current!, item.file, {
        onProgress: (progress) => record(id, { status: "uploading", progress }),
      });
      record(id, { status: "done", progress: 100, imageId: image.id, isCover: image.is_cover });
    } catch (error) {
      record(id, { status: "failed", progress: 0, error: describeAdminError(error) });
    }
  }

  async function applyGallery() {
    const productId = productIdRef.current;
    if (!productId) return;
    const plan = planGalleryFinish(selectionRef.current, resultsRef.current);
    setIsFinishing(true);
    setFinishError(null);
    try {
      if (plan.order) await productImagesAdminApi.reorder(productId, await withUnknownLiveImages(productId, plan.order));
      if (plan.coverImageId) await productImagesAdminApi.setCover(productId, plan.coverImageId);
      void queryClient.invalidateQueries({ queryKey: productsAdminKeys.root });
      onFinished(productId);
    } catch (error) {
      setFinishError(describeAdminError(error));
    } finally {
      setIsFinishing(false);
    }
  }

  async function run(ids: readonly string[]) {
    if (!productIdRef.current || busyRef.current) return;
    busyRef.current = true;
    setIsUploading(true);
    setFinishError(null);
    const selection = selectionRef.current;
    const queued = selection.items.filter((item) => ids.includes(item.id));
    for (const item of queued) record(item.id, { status: "waiting", progress: 0 });
    for (const item of queued) await uploadOne(item.id, item);
    busyRef.current = false;
    setIsUploading(false);
    if (allUploadsDone(selection, resultsRef.current)) await applyGallery();
  }

  return {
    uploads,
    isUploading,
    isFinishing,
    finishError,
    start: (productId, selection) => {
      productIdRef.current = productId;
      selectionRef.current = selection;
      void run(selection.items.map((item) => item.id));
    },
    retry: (ids) => void run(ids),
    finish: () => void applyGallery(),
  };
}

// The order PUT must name every live image. One that timed out on the client
// may still have been stored, so it goes last rather than failing the reorder.
async function withUnknownLiveImages(productId: string, chosen: string[]): Promise<string[]> {
  const live = (await productsAdminApi.getProduct(productId)).images;
  const liveIds = [...live].sort((a, b) => a.sort_order - b.sort_order).map((image) => image.id);
  return [...chosen.filter((id) => liveIds.includes(id)), ...liveIds.filter((id) => !chosen.includes(id))];
}
