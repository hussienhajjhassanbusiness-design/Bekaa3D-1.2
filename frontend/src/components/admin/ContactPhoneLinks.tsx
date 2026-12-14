import { telHref, whatsAppUrl } from "@/lib/admin/contactLinks";

const LINK = "inline-block py-2.5 font-semibold text-primary underline underline-offset-2 hover:text-primary-container tablet:py-0";

// The customer's phone as a tel: link, with a WhatsApp chat button beside it.
export function ContactPhoneLinks({ phone }: { phone: string }) {
  const tel = telHref(phone);
  const whatsApp = whatsAppUrl(phone);
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      {tel ? (
        <a href={tel} className={LINK}>
          {phone}
        </a>
      ) : (
        phone
      )}
      {whatsApp && (
        <a
          href={whatsApp}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center rounded-full border border-primary px-3 font-label text-label-sm font-semibold text-primary hover:bg-primary/10 tablet:min-h-0 tablet:py-1"
          aria-label={`Message ${phone} on WhatsApp`}
        >
          WhatsApp
        </a>
      )}
    </span>
  );
}
