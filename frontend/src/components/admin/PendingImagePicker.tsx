"use client";

import { useId, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/forms/Button";
import { FIELD_ERROR_CLASSES, FIELD_HINT_CLASSES, FieldErrorIcon } from "@/components/forms/fieldStyles";
import { precheckFiles, type UploadPrecheckRejection } from "@/components/forms/uploadTypes";
import {
  PRODUCT_IMAGE_ACCEPT,
  PRODUCT_IMAGE_UPLOAD_CONFIG,
  type PendingImage,
  type PendingImageSelection,
} from "@/lib/admin/products/pendingImages";

export interface PendingImagePickerProps {
  selection: PendingImageSelection;
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onSetCover: (id: string) => void;
}

// New-product images, chosen before the product exists: nothing is sent
// until "Create product" succeeds, then each file uploads with progress.
export function PendingImagePicker({ selection, onAdd, onRemove, onMove, onSetCover }: PendingImagePickerProps) {
  const inputId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [rejections, setRejections] = useState<readonly UploadPrecheckRejection[]>([]);
  const { items, coverId } = selection;

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    const result = precheckFiles(files, PRODUCT_IMAGE_UPLOAD_CONFIG, items.length);
    setRejections(result.rejected);
    if (result.accepted.length > 0) onAdd(result.accepted);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <section className="flex flex-col gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-5 shadow-sm tablet:p-6">
      <h2 className="font-headline text-headline-md text-on-surface">Images</h2>
      <p id={hintId} className={FIELD_HINT_CLASSES}>
        JPEG, PNG or WebP, up to 10 MB each and {PRODUCT_IMAGE_UPLOAD_CONFIG.maxFiles} in all. They upload
        after the product is created. The first image is the cover unless you pick another.
      </p>
      <div>
        <label htmlFor={inputId} className="inline-flex">
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            multiple
            accept={PRODUCT_IMAGE_ACCEPT}
            aria-describedby={hintId}
            onChange={handleChange}
            className="sr-only"
          />
          <span className="inline-flex min-h-11 cursor-pointer items-center rounded-control border-2 border-outline-variant bg-surface-container-lowest px-4 font-label text-label-md text-on-surface hover:border-outline focus-within:shadow-focus-ring">
            Choose images
          </span>
        </label>
      </div>
      {rejections.map((rejection, index) => (
        <p key={index} role="alert" className={FIELD_ERROR_CLASSES}>
          <FieldErrorIcon />
          <span className="min-w-0 break-words">{rejection.reason}</span>
        </p>
      ))}
      {items.length > 0 && (
        <ol aria-label="Chosen images" className="divide-y divide-outline-variant/30">
          {items.map((item, index) => (
            <PendingImageRow
              key={item.id}
              item={item}
              position={index + 1}
              isFirst={index === 0}
              isLast={index === items.length - 1}
              isCover={item.id === coverId}
              onRemove={onRemove}
              onMove={onMove}
              onSetCover={onSetCover}
            />
          ))}
        </ol>
      )}
    </section>
  );
}

interface PendingImageRowProps {
  item: PendingImage;
  position: number;
  isFirst: boolean;
  isLast: boolean;
  isCover: boolean;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onSetCover: (id: string) => void;
}

function PendingImageRow({ item, position, isFirst, isLast, isCover, onRemove, onMove, onSetCover }: PendingImageRowProps) {
  const name = item.file.name;
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- a local blob: preview */}
        <img
          src={item.previewUrl}
          alt=""
          className="h-16 w-16 shrink-0 rounded-control border border-outline-variant/40 bg-surface-container-low object-cover"
        />
        <span className="min-w-0 break-all font-body text-body-md text-on-surface">
          {position}. {name}
        </span>
        {isCover && (
          <span className="shrink-0 rounded-full bg-secondary-container px-3 py-1 font-label text-label-sm uppercase text-on-secondary-container">
            Cover
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" className="min-h-11" aria-label={`Move ${name} up`} disabled={isFirst} onClick={() => onMove(item.id, -1)}>
          Move up
        </Button>
        <Button type="button" variant="outline" size="sm" className="min-h-11" aria-label={`Move ${name} down`} disabled={isLast} onClick={() => onMove(item.id, 1)}>
          Move down
        </Button>
        {!isCover && (
          <Button type="button" variant="outline" size="sm" className="min-h-11" aria-label={`Set ${name} as cover`} onClick={() => onSetCover(item.id)}>
            Set as cover
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" className="min-h-11 text-error" aria-label={`Remove ${name}`} onClick={() => onRemove(item.id)}>
          Remove
        </Button>
      </div>
    </li>
  );
}
