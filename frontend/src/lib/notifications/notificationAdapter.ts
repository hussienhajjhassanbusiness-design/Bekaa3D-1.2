import type { NotificationItemModel } from "@/components/notifications/notificationTypes";
import type { NotificationReadDTO } from "./notificationTypes";

// The wire NotificationRead has no title/body, only type + payload, so both
// are derived here from `payload.event` (docs/notification-contract.md
// "Events in use"). The raw event key is never shown; an unknown event gets
// the per-type fallback. Payload values are read defensively and rendered
// as plain text only.
const TYPE_LABELS: Readonly<Record<string, string>> = {
  account: "Account",
  order: "Order",
  payment: "Payment",
  refund: "Refund",
  offer: "Offer",
  download: "Download",
  custom_request: "Custom request",
};
const UNKNOWN_TYPE_LABEL = "Notification";

function labelForType(type: string): string {
  return TYPE_LABELS[type] ?? UNKNOWN_TYPE_LABEL;
}

type Payload = Record<string, unknown>;

function text(payload: Payload, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function money(payload: Payload, centsKey: string): string | null {
  const cents = payload[centsKey];
  const currency = text(payload, "currency");
  if (typeof cents !== "number" || !Number.isInteger(cents) || !currency) return null;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  } catch {
    return null;
  }
}

function dateTime(payload: Payload, key: string): string | null {
  const iso = text(payload, key);
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

const order = (p: Payload) => {
  const number = text(p, "order_number");
  return number ? `order ${number}` : "your order";
};
const Order = (p: Payload) => {
  const number = text(p, "order_number");
  return number ? `Order ${number}` : "Your order";
};
const product = (p: Payload) => {
  const name = text(p, "product_name");
  return name ? `“${name}”` : "this product";
};

interface EventText {
  title: string;
  body: (payload: Payload) => string;
}

const EVENT_TEXTS: Readonly<Record<string, EventText>> = {
  "custom_request.submitted": {
    title: "New custom request",
    body: (p) => {
      const title = text(p, "project_title") ?? text(p, "title");
      return title ? `A customer submitted “${title}”.` : "A customer submitted a custom request.";
    },
  },
  "order.problem_reported": {
    title: "Problem reported",
    body: (p) => `A customer reported a problem with ${order(p)}.`,
  },
  "payment.confirmed": {
    title: "Payment confirmed",
    body: (p) => `We've confirmed the payment for ${order(p)}.`,
  },
  "order.placed": { title: "Order placed", body: (p) => `${Order(p)} has been placed.` },
  "order.awaiting_payment": {
    title: "We'll contact you to arrange payment",
    body: (p) => {
      const total = money(p, "total_cents");
      return `We'll contact you by WhatsApp or phone to arrange payment for ${order(p)}${total ? ` (${total})` : ""}.`;
    },
  },
  "order.checkout_expired": {
    title: "Order cancelled",
    body: (p) => `${Order(p)} was cancelled because it wasn't paid in time.`,
  },
  "payment.alert.manual_payment_due": {
    title: "Manual payment due",
    body: (p) => `${Order(p)} is waiting for payment. Contact the customer to arrange it.`,
  },
  "email.quota_warning": {
    title: "Email limit nearly used",
    body: (p) => {
      const sent = p["sent"];
      const limit = p["limit"];
      const used = typeof sent === "number" && typeof limit === "number" ? `${sent} of ${limit} emails` : "Most of the emails";
      return `${used} for this month have been sent. At 95% only sign-up, password and urgent payment emails go out; you can raise the limit in Settings.`;
    },
  },
  "offer.submitted": {
    title: "New offer",
    body: (p) => {
      const amount = money(p, "amount_cents");
      return amount ? `A customer offered ${amount} for ${product(p)}.` : `A customer made an offer on ${product(p)}.`;
    },
  },
  "offer.countered": {
    title: "New counter-offer",
    body: (p) => {
      const amount = money(p, "amount_cents");
      const by = dateTime(p, "responds_by");
      return `${amount ? `A counter-offer of ${amount}` : "A counter-offer"} was made on ${product(p)}.${by ? ` Reply by ${by}.` : ""}`;
    },
  },
  "offer.accepted": {
    title: "Offer accepted",
    body: (p) => {
      const amount = money(p, "agreed_amount_cents");
      const by = dateTime(p, "checkout_expires_at");
      return `The offer on ${product(p)} was accepted${amount ? ` at ${amount}` : ""}.${by ? ` Check out by ${by}.` : ""}`;
    },
  },
  "offer.rejected": { title: "Offer declined", body: (p) => `Your offer on ${product(p)} was declined.` },
  "offer.withdrawn": { title: "Offer withdrawn", body: (p) => `The customer withdrew their offer on ${product(p)}.` },
  "offer.expired": { title: "Offer expired", body: () => "Your offer expired before it was answered." },
  "offer.expiring_soon": {
    title: "Offer expiring soon",
    body: (p) => {
      const by = dateTime(p, "responds_by");
      return `The offer on ${product(p)} expires soon.${by ? ` Reply by ${by}.` : ""}`;
    },
  },
  "offer.checkout_expired": {
    title: "Offer checkout ended",
    body: () => "The checkout window for your accepted offer has ended.",
  },
  "refund.cancelled": {
    title: "Refund cancelled",
    body: (p) => {
      const amount = money(p, "amount_cents");
      return `${amount ? `A refund of ${amount}` : "A refund"} on ${order(p)} was cancelled.`;
    },
  },
  "stl.delivered": {
    title: "Digital file sent",
    body: (p) => `We've emailed you the digital file for ${product(p)} (${order(p)}).`,
  },
  "order.cancelled": {
    title: "Order cancelled",
    body: (p) => {
      const what =
        p["order_cancelled"] === false ? `Some items in ${order(p)} were cancelled.` : `${Order(p)} was cancelled.`;
      const message = typeof p["message"] === "string" ? p["message"].trim() : "";
      return message ? `${what} Reason: ${message}` : what;
    },
  },
  "order.ready_to_ship": { title: "Order ready to ship", body: (p) => `${Order(p)} is ready and will ship soon.` },
  "order.shipped": { title: "Order shipped", body: (p) => `${Order(p)} is on its way.` },
  "order.ready_for_pickup": { title: "Ready for pickup", body: (p) => `${Order(p)} is ready for pickup.` },
  "order.delivered": { title: "Order delivered", body: (p) => `${Order(p)} has been delivered.` },
  "order.picked_up": { title: "Order picked up", body: (p) => `${Order(p)} has been picked up.` },
};

function eventKey(payload: Payload): string | null {
  const event = payload["event"];
  return typeof event === "string" && event.length > 0 ? event : null;
}

export function adaptNotification(dto: NotificationReadDTO): NotificationItemModel {
  const label = labelForType(dto.type);
  const payload: Payload = dto.payload ?? {};
  const key = eventKey(payload);
  const known = key !== null && Object.hasOwn(EVENT_TEXTS, key) ? EVENT_TEXTS[key] : undefined;

  return {
    id: dto.id,
    type: dto.type,
    title: known?.title ?? label,
    body: known ? known.body(payload) : `You have a new ${label.toLowerCase()} notification.`,
    isRead: dto.read,
    createdAt: dto.created_at,
  };
}
