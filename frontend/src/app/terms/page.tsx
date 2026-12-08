import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "@/components/legal/LegalPage";

export const metadata: Metadata = {
  title: "Terms of sale — Bekaa3D",
  // Placeholder text: kept out of search results until the owner's version lands.
  robots: { index: false, follow: true },
};

// C4 (DEPLOY-production-plan.md §11): the route, footer link, checkout link
// and structure exist; the wording is the owner's. The points follow what
// checkout already asks the customer to accept (checkoutCopy.ts CONSENT_COPY).
const SECTIONS: readonly LegalSection[] = [
  {
    heading: "Who we are",
    covers: ["The business name, address and how to contact us."],
  },
  {
    heading: "Orders",
    covers: [
      "When an order is accepted, and that physical items are printed to order.",
      "Custom requests and accepted offers (Bring Your Idea).",
    ],
  },
  {
    heading: "Prices and payment",
    covers: [
      "Prices are in USD.",
      "Online orders: we contact you to arrange payment, and confirm it by hand; an unpaid order is released after the hold period.",
      "Cash on delivery or at pickup: the full amount is paid in cash, within the shop's cash limits.",
    ],
  },
  {
    heading: "Delivery and pickup",
    covers: [
      "Delivery is by courier; the courier sets and collects its own delivery fee, which is not part of the order total.",
      "Pickup address and hours.",
    ],
  },
  {
    heading: "Digital files",
    covers: [
      "Digital design files are sold as final sale: a digital file purchase can't be cancelled or returned.",
      "Our team emails the file after payment is confirmed.",
      "What you may and may not do with a purchased file.",
    ],
  },
  {
    heading: "Cancellations, returns and refunds",
    covers: [
      "Until when a physical order can be cancelled, and how to ask.",
      "Returns of physical items, damaged or wrong items, and how refunds are paid.",
    ],
  },
  {
    heading: "Reviews and content you send",
    covers: ["Rules for reviews, and the rights you grant us over images and descriptions you send."],
  },
  {
    heading: "Liability and changes",
    covers: ["Limits of our liability, the governing law, and how we announce changes to these terms."],
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of sale"
      intro="The terms that apply when you buy from Bekaa3D."
      sections={SECTIONS}
    />
  );
}
