import type { Metadata } from "next";
import { LegalPage, type LegalSection } from "@/components/legal/LegalPage";

export const metadata: Metadata = {
  title: "Privacy policy — Bekaa3D",
  // Placeholder text: kept out of search results until the owner's version lands.
  robots: { index: false, follow: true },
};

// C4 (DEPLOY-production-plan.md §11): the route, footer link and structure
// exist; the wording is the owner's. Each section lists what this shop
// actually does with data, so the final text can be checked against it.
const SECTIONS: readonly LegalSection[] = [
  {
    heading: "Who we are",
    covers: ["The business name and how to contact us about privacy questions."],
  },
  {
    heading: "What we collect",
    covers: [
      "Account details: your email address and a password (stored only as a one-way hash).",
      "Order details: delivery or pickup choice, delivery addresses and a contact phone number.",
      "What you send us: contact messages, Bring Your Idea descriptions and images, offers and reviews.",
      "Security data: IP addresses kept only as keyed hashes, and session records.",
    ],
  },
  {
    heading: "Why we use it",
    covers: [
      "To run your account, take and fulfil orders, and reply to your messages.",
      "To contact you about payment for an order (we arrange payment with you directly).",
      "To protect the shop from abuse (rate limits, the verification check on forms).",
    ],
  },
  {
    heading: "Who we share it with",
    covers: [
      "The courier, for delivery: name, address and phone of that order.",
      "Cloudflare, which runs the verification check on our forms and protects the site.",
      "Our email provider, to send account and order emails.",
    ],
  },
  {
    heading: "How long we keep it",
    covers: [
      "Unverified accounts are removed after 30 days; Bring Your Idea attachments after 90 days (current settings).",
      "How long order records and backups are kept.",
    ],
  },
  {
    heading: "Your choices",
    covers: [
      "Download a copy of your data, or delete your account, from My account → Profile.",
      "How to reach us for any other request.",
    ],
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      intro="How Bekaa3D collects, uses and protects your personal information."
      sections={SECTIONS}
    />
  );
}
