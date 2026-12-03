"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { WhatsAppGlyph } from "@/components/ui/WhatsAppGlyph";
import { buildWhatsAppHref } from "@/lib/catalog/whatsapp";

export interface FloatingWhatsAppButtonProps {
  // Already-normalized data from a future public-settings adapter
  // (PublicSettingsModel.whatsappNumber) — this component never fetches
  // settings itself. `null` means "no WhatsApp number configured,"
  // never guessed or defaulted.
  whatsappNumber: string | null;
}

// #FVS022-FLOATING-WHATSAPP-BUTTON
//
// Purely presentational. Reuses buildWhatsAppHref directly (owned by
// FVS-014's #ARCHITECTURE-WHATSAPP-ADAPTER) rather than duplicating
// wa.me construction/encoding logic. Renders nothing if no valid
// destination exists — never a hardcoded fallback number
// (FRONTEND-VERTICAL-SLICE-PLAN.md FVS-022's own "never hardcode a
// fallback phone number" line).
//
// `--mobile-sticky-action-offset` is a CSS custom-property seam (not
// yet set by anything) so a future FVS-014 mobile sticky action bar
// can coordinate vertical position without this component inventing a
// magic pixel offset tied to a bar that doesn't exist yet.
//
// It never covers a control: while a link, button or field sits under it
// the button fades out and lets taps through (useYieldsToControls), and
// comes back once the page scrolls clear. Keyboard focus still shows it.
export function FloatingWhatsAppButton({ whatsappNumber }: FloatingWhatsAppButtonProps) {
  const ref = useRef<HTMLAnchorElement>(null);
  const href = whatsappNumber ? buildWhatsAppHref(whatsappNumber) : null;
  const yielding = useYieldsToControls(ref, Boolean(href));

  if (!href) {
    return null;
  }

  return (
    <a
      ref={ref}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Chat with us on WhatsApp"
      data-floating-whatsapp=""
      // Stitch §7 FAB: 56px circle, shadow-xl, scale on hover. Fill is
      // WhatsApp's own Teal Green (#128c7e, Dark Teal on hover) instead of
      // the #25d366 brand green: a white glyph on #25d366 is 2.0:1, below
      // the 3:1 non-text minimum; on Teal Green it is 4.1:1. z-30 keeps it
      // under the sticky header (40) and every dialog/sheet (50). The
      // offset respects the device safe area and the sticky-action seam.
      className={`fixed z-30 flex h-14 w-14 [--fab-inset:1rem] tablet:[--fab-inset:2rem] items-center justify-center rounded-full bg-whatsapp-strong text-white shadow-xl ring-1 ring-white/40 transition-[transform,background-color,opacity] duration-200 ease-standard hover:scale-110 hover:bg-whatsapp-deep focus-visible:pointer-events-auto focus-visible:opacity-100 motion-reduce:transition-none motion-reduce:hover:scale-100 ${
        yielding ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
      style={{
        right: "calc(var(--fab-inset) + env(safe-area-inset-right, 0px))",
        bottom: "calc(var(--fab-inset) + env(safe-area-inset-bottom, 0px) + var(--mobile-sticky-action-offset, 0px))",
      }}
    >
      <WhatsAppGlyph className="h-7 w-7" />
    </a>
  );
}

const CONTROL_SELECTOR =
  'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';

// True while any control lies under the button's corners or centre; rechecked on
// scroll, resize and DOM changes, at most once per animation frame.
export function useYieldsToControls(ref: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [yielding, setYielding] = useState(false);

  useEffect(() => {
    const button = ref.current;
    if (!active || !button || typeof document.elementsFromPoint !== "function") return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const r = button.getBoundingClientRect();
      const points: ReadonlyArray<readonly [number, number]> = [
        [r.left + 6, r.top + 6],
        [r.right - 6, r.top + 6],
        [r.left + 6, r.bottom - 6],
        [r.right - 6, r.bottom - 6],
        [r.left + r.width / 2, r.top + r.height / 2],
      ];
      const covers = points.some(([x, y]) =>
        document
          .elementsFromPoint(x, y)
          .some((node) => node !== button && !button.contains(node) && node.closest(CONTROL_SELECTOR) !== null)
      );
      setYielding(covers);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [ref, active]);

  return yielding;
}
