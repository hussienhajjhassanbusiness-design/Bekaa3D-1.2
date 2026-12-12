"use client";

import { AdminBackLink } from "@/components/admin/adminUi";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/feedback/Alert";
import { ProductForm } from "@/components/admin/ProductForm";
import { PendingImagePicker } from "@/components/admin/PendingImagePicker";
import { PendingImageUploadList } from "@/components/admin/PendingImageUploadList";
import { useAdminProductCreate } from "@/lib/admin/products/useAdminProductMutations";
import { useProductFormReferenceData } from "@/lib/admin/products/useProductFormReferenceData";
import { usePendingImageUploads } from "@/lib/admin/products/usePendingImageUploads";
import {
  physicalRequiredFieldErrors,
  videoUrlFieldErrors,
  isValidSlugFormat,
  toCreateBody,
  describeProductError,
  type ProductFieldErrors,
} from "@/lib/admin/products/productAdminAdapter";
import { EMPTY_PRODUCT_FORM_VALUES } from "@/lib/admin/products/productAdminTypes";
import {
  EMPTY_PENDING_SELECTION,
  addPendingImages,
  movePendingImage,
  removePendingImage,
  setPendingCover,
  type PendingImage,
} from "@/lib/admin/products/pendingImages";

function createLocalId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export default function AdminNewProductPage() {
  const router = useRouter();
  const createMutation = useAdminProductCreate();
  const referenceData = useProductFormReferenceData();
  const [form, setForm] = useState(EMPTY_PRODUCT_FORM_VALUES);
  const [fieldErrors, setFieldErrors] = useState<ProductFieldErrors | undefined>(undefined);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [images, setImages] = useState(EMPTY_PENDING_SELECTION);
  // Once set, the product exists: the form is gone and only uploads remain.
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  // The selection as it was when Create was clicked: what gets uploaded and shown.
  const [submitted, setSubmitted] = useState(EMPTY_PENDING_SELECTION);
  const editHref = created ? `/admin/products/${created.id}/edit` : "";
  const uploads = usePendingImageUploads((productId) => router.push(`/admin/products/${productId}/edit`));

  // Preview URLs are created on add and revoked on remove; this frees the rest.
  const previewsRef = useRef<readonly PendingImage[]>([]);
  useEffect(() => {
    previewsRef.current = images.items;
  }, [images.items]);
  useEffect(() => () => previewsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl)), []);

  function handleAddImages(files: File[]) {
    const added = files.map((file) => ({ id: createLocalId(), file, previewUrl: URL.createObjectURL(file) }));
    setImages((current) => addPendingImages(current, added));
  }

  function handleRemoveImage(id: string) {
    const removed = images.items.find((item) => item.id === id);
    if (removed) URL.revokeObjectURL(removed.previewUrl);
    setImages((current) => removePendingImage(current, id));
  }

  async function handleSubmit() {
    setBannerMessage(null);
    const errors: ProductFieldErrors = {};
    if (!form.name) errors.name = "Name is required.";
    if (!form.slug || !isValidSlugFormat(form.slug)) {
      errors.slug = "Enter a slug using lowercase letters, digits, and single hyphens.";
    }
    if (!form.categoryId) errors.categoryId = "Select a category.";
    if (form.priceCents === null) errors.priceCents = "Enter a price.";
    Object.assign(errors, physicalRequiredFieldErrors(form), videoUrlFieldErrors(form));
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    setFieldErrors(undefined);

    const chosen = images;
    try {
      const product = await createMutation.mutateAsync(toCreateBody(form));
      if (chosen.items.length === 0) {
        router.push(`/admin/products/${product.id}/edit`);
        return;
      }
      setSubmitted(chosen);
      setCreated({ id: product.id, name: product.name });
      uploads.start(product.id, chosen);
    } catch (error) {
      const result = describeProductError(error);
      if (result.fieldErrors) {
        setFieldErrors(result.fieldErrors);
      } else {
        setBannerMessage(result.bannerMessage ?? null);
      }
    }
  }

  if (created) {
    return (
      <>
        <h1 className="mt-2 break-words font-headline text-headline-lg text-on-surface">{created.name}</h1>
        <div className="mt-4">
          <Alert variant="success" message="Product created." />
        </div>
        <div className="mt-6 max-w-form">
          <PendingImageUploadList
            selection={submitted}
            uploads={uploads.uploads}
            isUploading={uploads.isUploading}
            isFinishing={uploads.isFinishing}
            finishError={uploads.finishError}
            onRetry={uploads.retry}
            onFinish={uploads.finish}
            productHref={editHref}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div>
        <AdminBackLink href="/admin/products">Products</AdminBackLink>
      </div>
      <h1 className="mt-2 break-words font-headline text-headline-lg text-on-surface">New product</h1>
      {bannerMessage && (
        <div className="mt-4">
          <Alert variant="error" message={bannerMessage} />
        </div>
      )}
      <div className="mt-6 max-w-form">
        <ProductForm
          mode="create"
          value={form}
          onChange={setForm}
          categories={referenceData.categories}
          materials={referenceData.materials}
          colours={referenceData.colours}
          fieldErrors={fieldErrors}
          isSubmitting={createMutation.isPending}
          submitLabel="Create product"
          onSubmit={() => void handleSubmit()}
          extraSection={
            <PendingImagePicker
              selection={images}
              onAdd={handleAddImages}
              onRemove={handleRemoveImage}
              onMove={(id, direction) => setImages((current) => movePendingImage(current, id, direction))}
              onSetCover={(id) => setImages((current) => setPendingCover(current, id))}
            />
          }
        />
      </div>
    </>
  );
}
