// Links an administrator uses to reach a customer, and to open a payment's
// transaction link. The phone is the order's E.164 contact phone (BR-078).

// https://wa.me/<digits>: E.164 without the "+" (WhatsApp's click-to-chat).
export function whatsAppUrl(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}` : null;
}

export function telHref(phone: string): string | null {
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned ? `tel:${cleaned}` : null;
}

// A manual payment's reference is a transaction code or a link: only an
// https:// link is clickable; anything else (http:, javascript:, a code) is text.
export function referenceHref(reference: string): string | null {
  if (!reference.startsWith("https://")) return null;
  try {
    return new URL(reference).protocol === "https:" ? reference : null;
  } catch {
    return null;
  }
}
