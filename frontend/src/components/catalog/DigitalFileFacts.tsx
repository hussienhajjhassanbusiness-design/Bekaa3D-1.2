import { Icon, type IconName } from "@/components/ui/Icon";
import { fileFormatsFromDescription } from "@/lib/catalog/fileFormats";

export interface DigitalFileFactsProps {
  description: string | null;
  // ProductDetail.capabilities.can_offer: explain the offer only where it exists.
  canOffer: boolean;
}

export const DIGITAL_FILE_COPY = {
  delivery: "Emailed to you within 24 hours after payment.",
  finalSale: "Final sale: a digital file can't be cancelled or returned.",
  offer: "Make an offer: suggest your own price, and we'll accept, counter or decline it.",
} as const;

function Fact({ icon, children }: { icon: IconName; children: string }) {
  return (
    <li className="flex items-start gap-3">
      <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
      <span>{children}</span>
    </li>
  );
}

// What a digital file buyer gets (ADR-019, ADR-055). Formats are only those
// the description names; nothing is shown when it names none.
export function DigitalFileFacts({ description, canOffer }: DigitalFileFactsProps) {
  const formats = fileFormatsFromDescription(description);
  return (
    <section
      aria-labelledby="digital-file-facts-heading"
      className="rounded-card border border-outline-variant/30 bg-surface-container-low p-5"
    >
      <h2 id="digital-file-facts-heading" className="mb-3 font-label text-label-caps uppercase text-on-surface-variant">
        About this digital file
      </h2>
      <ul className="flex flex-col gap-2 font-body text-body-md text-on-surface">
        {formats.length > 0 && <Fact icon="deployed-code">{`Formats: ${formats.join(", ")}`}</Fact>}
        <Fact icon="mail">{DIGITAL_FILE_COPY.delivery}</Fact>
        <Fact icon="info">{DIGITAL_FILE_COPY.finalSale}</Fact>
        {canOffer && <Fact icon="sell">{DIGITAL_FILE_COPY.offer}</Fact>}
      </ul>
    </section>
  );
}
