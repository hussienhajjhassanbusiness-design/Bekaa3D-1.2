// Frontend-owned checkout copy (FVS-026). Nothing here is server text.

// PENDING LEGAL REVIEW — the consent wording below is working copy so the
// checkout is usable. It is NOT approved legal text (open item Q8 in
// docs/backend-handoff/CURRENT-BACKEND-DRIFT-AUDIT.md). The backend only
// requires the booleans: accept_terms (always), accept_digital_final_sale
// (while an STL line remains) and accept_cash_terms (cash). Do not add
// further consent checkboxes: the contract has no field for them.
export const CONSENT_COPY = {
  terms: "I agree to the Bekaa3D terms of sale for this order.",
  digitalFinalSale:
    "I understand that digital design files are sold as final sale: a digital file purchase can't be cancelled or returned.",
  cashTerms: "I agree to pay the full amount in cash to the courier on delivery, or at pickup.",
} as const;

// ADR-024: the website charges no shipping. The courier sets and collects
// the delivery fee separately. No zones, no threshold, no estimate.
export const FULFILLMENT_COPY = {
  deliveryHint: "We hand your order to a courier. The website doesn't charge for delivery.",
  courierFee:
    "The courier sets the delivery fee and you pay it to them directly on delivery. It isn't part of your order total.",
  // Shown beside every pre-order total, so nobody is surprised at the door.
  deliveryFeeNotIncluded: "Delivery fee is paid to the courier, not included here.",
  pickupHint: "Collect your order from us. There's no delivery fee.",
  // ADR-019: STL files are emailed by our team, never downloaded from the
  // site (phase 5E fixed copy that promised a download).
  digitalOnly:
    "Your order only has digital files, so nothing is shipped. Our team emails each file to you within 24 hours after your payment is confirmed.",
  mixedDigital:
    "Digital files in this order aren't shipped: our team emails them to you within 24 hours after your payment is confirmed.",
} as const;

export const PAYMENT_COPY = {
  onlineLabel: "Pay by transfer (Whish or OMT) — we'll contact you.",
  onlineHint: "Your order counts as paid only once we confirm the payment.",
  cashLabel: "Pay in cash",
  cashHint: "Pay the courier on delivery, or pay when you pick up your order.",
  cashNeedsPhysical:
    "Cash isn't available because this order includes digital files. Cash is only for orders of physical items.",
} as const;

const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;

// The public manual_payment_hold_period in words: whole days when it is
// whole days, otherwise hours. Null for a missing or invalid value.
export function formatHoldPeriod(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < HOUR_SECONDS) return null;
  if (seconds % DAY_SECONDS === 0) {
    const days = seconds / DAY_SECONDS;
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  const hours = Math.floor(seconds / HOUR_SECONDS);
  return `${hours} hour${hours === 1 ? "" : "s"}`;
}

export function transferHoldSentence(seconds: number | null | undefined): string | null {
  const period = formatHoldPeriod(seconds);
  return period ? `We hold your order for ${period}.` : null;
}

// Why a line can't be checked out (PurchaseRefusal + over_cap).
export function refusalReasonText(reason: string, maxQuantity: number | null): string {
  switch (reason) {
    case "unavailable":
      return "is currently unavailable.";
    case "whatsapp_only":
      return "can only be ordered through WhatsApp.";
    case "not_listed":
      return "is no longer available.";
    case "over_cap":
      return maxQuantity !== null && maxQuantity > 0
        ? `is limited to ${maxQuantity} per order. Reduce the quantity in your cart.`
        : "is above its quantity limit. Reduce the quantity in your cart.";
    default:
      return "can't be ordered right now.";
  }
}
