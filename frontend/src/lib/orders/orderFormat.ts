// Display-only date formatting for order pages (the server's ISO instants,
// shown in the viewer's own time zone). Never parses or computes dates.
export function formatOrderDate(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long" }).format(new Date(iso));
}

export function formatOrderDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" }).format(new Date(iso));
}

// Frontend-owned wording for the server's enums (the values themselves are
// never shown). Unknown values fall back to neutral text.
export function fulfillmentLabel(method: string | null): string {
  if (method === "delivery") return "Delivery";
  if (method === "pickup") return "Pickup";
  if (method === null) return "Digital files only";
  return "Fulfillment unavailable";
}

// The ready date's label, worded the same for customer, admin and checkout.
export function readyDateLabel(method: string | null): string {
  return method === "pickup" ? "Estimated ready for pickup from" : "Estimated dispatch";
}

// Tax is always zero in V1 (BR-059); a zero row is noise, so it is hidden.
export function showsTax(tax: { amountCents: number } | { amount_cents: number }): boolean {
  return ("amountCents" in tax ? tax.amountCents : tax.amount_cents) !== 0;
}

export function paymentMethodLabel(method: string): string {
  if (method === "cash") return "Cash";
  if (method === "online") return "Pay by transfer";
  return "Payment method unavailable";
}
