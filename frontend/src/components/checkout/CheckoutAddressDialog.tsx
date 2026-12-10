"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { AddressForm } from "@/components/account/AddressForm";
import { DialogShell } from "@/components/feedback/DialogShell";
import { Button } from "@/components/forms/Button";
import { Icon } from "@/components/ui/Icon";
import { describeAddressWriteError } from "@/lib/addresses/addressErrors";
import { addressFormDefaults, buildAddressCreatePayload, type AddressFormValues } from "@/lib/addresses/addressPayloads";
import { useCreateAddress } from "@/lib/addresses/useAddresses";
import type { FieldValidationError } from "@/lib/api/validationErrors";

export interface CheckoutAddressDialogProps {
  // Called with the server's id for the new address, to select it.
  onCreated: (addressId: string) => void;
  isFirstAddress: boolean;
  disabled?: boolean;
}

const PANEL_CLASSNAME =
  "w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-card border border-outline-variant/30 bg-surface-container-lowest p-5 shadow-2xl tablet:p-8";

// Adds an address without leaving checkout (POST /me/addresses, the address
// book's own hook). Portalled and stopping submit, so saving the address can
// never submit the checkout form it is opened from.
export function CheckoutAddressDialog({ onCreated, isFirstAddress, disabled = false }: CheckoutAddressDialogProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button ref={buttonRef} type="button" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
        <Icon name="add" className="h-4 w-4" />
        Add a new address
      </Button>
      {open &&
        createPortal(
          <div onSubmit={(event: FormEvent) => event.stopPropagation()}>
            <AddressDialogBody
              isFirstAddress={isFirstAddress}
              onClose={() => {
                setOpen(false);
                buttonRef.current?.focus();
              }}
              onCreated={(addressId) => {
                setOpen(false);
                onCreated(addressId);
              }}
            />
          </div>,
          document.body
        )}
    </>
  );
}

// Mounted only while open, so the write hook exists only when it can be used.
function AddressDialogBody({
  isFirstAddress,
  onClose,
  onCreated,
}: {
  isFirstAddress: boolean;
  onClose: () => void;
  onCreated: (addressId: string) => void;
}) {
  const titleId = useId();
  const createAddress = useCreateAddress();
  const [formError, setFormError] = useState<string | null>(null);

  async function handleSubmit(values: AddressFormValues): Promise<FieldValidationError[] | void> {
    setFormError(null);
    try {
      const created = await createAddress.mutateAsync(buildAddressCreatePayload(values));
      onCreated(created.id);
    } catch (error) {
      const description = describeAddressWriteError(error);
      setFormError(description.formMessage);
      return [...description.fieldErrors];
    }
  }

  return (
    <DialogShell open onClose={onClose} isBusy={createAddress.isPending} labelledBy={titleId} panelClassName={PANEL_CLASSNAME}>
      <h2 id={titleId} className="mb-6 font-headline text-headline-md text-on-surface">
        Add a delivery address
      </h2>
      <AddressForm
        initialValues={addressFormDefaults()}
        submitLabel="Save and use this address"
        onSubmit={handleSubmit}
        onCancel={onClose}
        formError={formError}
        defaultIsAutomatic={isFirstAddress}
      />
    </DialogShell>
  );
}
