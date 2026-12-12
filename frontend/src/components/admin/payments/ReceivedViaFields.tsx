import { SelectField } from "@/components/forms/SelectField";
import { TextField } from "@/components/forms/TextField";
import { RECEIVED_VIA_OPTIONS, RECEIVED_VIA_OTHER_MAX } from "@/lib/admin/payments/adminPaymentPresentation";
import type { ReceivedVia } from "@/lib/admin/payments/adminPaymentTypes";

export interface ReceivedViaErrors {
  via?: string;
  viaOther?: string;
}

// How a manual payment's money arrived (ADR-049 d15): confirm and record-capture.
export function receivedViaErrors(via: ReceivedVia | "", viaOther: string): ReceivedViaErrors {
  const errors: ReceivedViaErrors = {};
  if (via === "") errors.via = "Choose how the money arrived.";
  if (via === "other" && !viaOther.trim()) errors.viaOther = "Name the payment method.";
  return errors;
}

export function receivedViaBody(via: ReceivedVia | "", viaOther: string) {
  return {
    ...(via ? { received_via: via } : {}),
    ...(via === "other" ? { received_via_other: viaOther.trim() } : {}),
  };
}

export function ReceivedViaFields({
  via,
  viaOther,
  onVia,
  onViaOther,
  errors,
}: {
  via: ReceivedVia | "";
  viaOther: string;
  onVia: (next: ReceivedVia | "") => void;
  onViaOther: (next: string) => void;
  errors: ReceivedViaErrors;
}) {
  return (
    <>
      <SelectField label="Method" value={via} onChange={(e) => onVia(e.target.value as ReceivedVia | "")} error={errors.via}>
        <option value="">Choose how it was paid</option>
        {RECEIVED_VIA_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </SelectField>
      {via === "other" && (
        <TextField
          label="Which method?"
          value={viaOther}
          maxLength={RECEIVED_VIA_OTHER_MAX}
          onChange={(e) => onViaOther(e.target.value)}
          error={errors.viaOther}
        />
      )}
    </>
  );
}
