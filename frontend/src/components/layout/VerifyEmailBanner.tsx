"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Container } from "@/components/ui/Container";
import { Icon } from "@/components/ui/Icon";
import { useAuth } from "@/lib/auth/AuthProvider";

export const VERIFY_EMAIL_BANNER_TEXT =
  "Verify your email to buy, save to your wishlist, make offers and add addresses.";

// The verification pages already speak for themselves.
const HIDDEN_ON = ["/verify-email", "/login", "/register"];

// The one "Verify your email" notice for a signed-in, unverified customer.
// Pages hide their own verify prompts instead of repeating this one.
export function VerifyEmailBanner() {
  const pathname = usePathname();
  const { user } = useAuth();
  if (!user || user.emailVerified) return null;
  if (HIDDEN_ON.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return null;

  return (
    <div role="status" className="border-b border-warning-outline bg-warning-container text-on-warning-container">
      <Container className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-body-md">
        <Icon name="mail" className="h-5 w-5 shrink-0" />
        <span className="min-w-0 flex-1">{VERIFY_EMAIL_BANNER_TEXT}</span>
        <Link
          href="/verify-email/resend"
          className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4"
        >
          Resend the verification email
        </Link>
      </Container>
    </div>
  );
}
