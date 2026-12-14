// The administrator's words for each setting (walkthrough A3). The backend
// registry's descriptions are written for developers (error codes, ADRs,
// number formats), so the settings screen shows these instead.
export interface SettingCopy {
  label: string;
  description: string;
  // Shown after a whole-number field, e.g. "%".
  unit?: string;
}

export const SETTING_COPY: Readonly<Record<string, SettingCopy>> = {
  accepting_orders: {
    label: "Accepting orders",
    description: "When off, customers can't place new orders. Orders already placed carry on as normal.",
  },
  cash_payment_enabled: {
    label: "Cash payment",
    description: "Offer cash on delivery or at pickup at checkout. Cash orders already placed aren't affected.",
  },
  cash_max_order_total: {
    label: "Highest order total for cash",
    description: "Orders above this total can't be paid in cash.",
  },
  cash_max_open_orders: {
    label: "Unpaid cash orders per customer",
    description: "How many unpaid cash orders one customer, or one phone number, may have at the same time.",
  },
  manual_max_open_orders: {
    label: "Unpaid transfer orders per customer",
    description: "How many orders waiting for a transfer one customer may have at the same time.",
  },
  manual_payment_hold_period: {
    label: "Time to pay by transfer",
    description:
      "How long an order paid by transfer waits for the money before it's cancelled automatically. Customers are told this at checkout.",
  },
  checkout_hold_period: {
    label: "Time to pay online",
    description: "How long an unpaid online checkout is kept before it's cancelled automatically.",
  },
  email_monthly_limit: {
    label: "Emails per month",
    description:
      "The most emails the shop sends in a calendar month. The last 5% is kept for sign-up and password emails and urgent payment alerts; the rest wait for the next month.",
  },
  email_daily_limit: {
    label: "Emails per day",
    description: "The most emails the shop sends in a day. Once it's reached, emails wait until the next day.",
  },
  email_warn_percent: {
    label: "Warn me at",
    description:
      "You get a notice when this share of the monthly email limit is used, and again at 95%.",
    unit: "%",
  },
  pickup_address: {
    label: "Pickup address",
    description: "Where customers collect pickup orders. Shown at checkout and in the “ready for pickup” message.",
  },
  pickup_hours: {
    label: "Pickup hours",
    description: "Opening hours, shown with the pickup address.",
  },
  whatsapp_number: {
    label: "WhatsApp number",
    description:
      "The business number for the WhatsApp button and product chats. Pick the country, then type the number; it is saved in international form, for example +96170123456.",
  },
  minimum_offer_percentage: {
    label: "Lowest offer allowed",
    description: "The smallest offer a customer can make, as a share of the product's price.",
    unit: "%",
  },
  offer_response_window: {
    label: "Time to answer an offer",
    description: "How long you or the customer have to reply to an offer before it expires.",
  },
  offer_checkout_window: {
    label: "Time to buy at an accepted price",
    description: "How long an accepted offer can be bought at its agreed price.",
  },
  offer_rejection_cooldown: {
    label: "Wait after a declined offer",
    description: "How long a customer waits before offering again on the same product. 0 means no wait.",
  },
  unverified_account_purge_period: {
    label: "Delete unconfirmed accounts after",
    description: "Accounts whose email address was never confirmed are deleted after this long.",
  },
  security_token_retention_period: {
    label: "Keep expired email links for",
    description: "How long expired confirmation and password-reset links are kept before they're deleted.",
  },
  session_retention_period: {
    label: "Keep ended sign-ins for",
    description: "How long the records of ended sign-in sessions are kept before they're deleted.",
  },
  custom_request_attachment_retention: {
    label: "Keep Bring Your Idea images for",
    description: "How long the images sent with a Bring Your Idea request are kept. A change applies to new requests.",
  },
};

// A key the table doesn't know yet: its name in words, and no developer text.
export function settingCopyFor(key: string): SettingCopy {
  const known = SETTING_COPY[key];
  if (known) return known;
  const words = key.split("_").join(" ");
  return { label: words.charAt(0).toUpperCase() + words.slice(1), description: "" };
}
