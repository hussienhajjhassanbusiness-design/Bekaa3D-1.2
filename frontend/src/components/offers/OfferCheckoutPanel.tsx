"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ConsentCheckboxGroup, type ConsentKey } from "@/components/checkout/ConsentCheckboxGroup";
import { Alert } from "@/components/feedback/Alert";
import { AwaitAdminContactNotice } from "@/components/checkout/CheckoutConfirmation";
import { Button } from "@/components/forms/Button";
import { TextField } from "@/components/forms/TextField";
import { ACCOUNT_TEXT_LINK } from "@/components/account/accountUi";
import { Icon } from "@/components/ui/Icon";
import { AUTH_SESSION_QUERY_KEY } from "@/lib/auth/authSession";
import { buildLoginRedirectPath } from "@/lib/auth/returnTo";
import { useCheckoutAttemptTracker } from "@/lib/checkout/checkoutIdempotency";
import { adaptCheckoutRead, type CheckoutResultModel } from "@/lib/checkout/checkoutModel";
import { followPaymentRedirect } from "@/lib/checkout/paymentRedirect";
import { describeOfferCheckoutError, type OfferCheckoutErrorOutcome } from "@/lib/offers/offerErrors";
import { offerKeys } from "@/lib/offers/offerKeys";
import { formatMoney } from "@/lib/offers/offerModel";
import { OFFER_CHECKOUT_BODY, type OfferCheckoutRequestDTO, type OfferDetailReadDTO } from "@/lib/offers/offerTypes";
import { MAX_CONTACT_PHONE } from "@/lib/checkout/checkoutPayload";
import { useOfferCheckout } from "@/lib/offers/useOffers";
import { formatOrderDateTime } from "@/lib/orders/orderFormat";

const OFFER_PHONE_MISSING = "Enter a phone number so we can contact you to arrange payment.";

type Phase =
  | { kind: "editing" }
  | { kind: "submitting" }
  | { kind: "uncertain"; message: string }
  | { kind: "redirecting"; result: CheckoutResultModel }
  | { kind: "placed"; result: CheckoutResultModel }
  | { kind: "payment-not-started"; message: string; orderId: string | null; orderNumber: string | null }
  | { kind: "already-active"; message: string; resumeUrl: string | null };

// Both consents true, no provider; contact_phone only once the server asked
// for it (manual provider). One key covers every press of the same body.
function checkoutBody(phoneRequired: boolean, phone: string): OfferCheckoutRequestDTO {
  return phoneRequired ? { ...OFFER_CHECKOUT_BODY, contact_phone: phone.trim() } : OFFER_CHECKOUT_BODY;
}

// #FVS-OFFERS-CHECKOUT (phase 6C)
//
// POST /api/v1/me/offers/{id}/checkout for an `accepted` offer. The server
// charges the lower of the agreed amount and today's price (ADR-051 d7), shown
// from the response's order total; nothing here computes or overrides a price. Online payment only (the order is STL-only,
// and cash needs every line physical, ADR-024). Same safety rules as cart
// checkout: one in-flight press, an Idempotency-Key bound to the body, an
// unknown outcome locks to a same-key retry, and an online order goes to the
// server's redirect_url as given. The payment result is the order page's
// (FVS-027); the offer becomes `paid` only after the backend verifies it.
//
// Batch 7: classes and wrappers only (primary-bordered card, Batch 6 consent
// rows, agreed price in the bold primary offer role). The submit, phases,
// idempotency tracker and redirect are byte-for-byte unchanged.
export function OfferCheckoutPanel({ offer }: { offer: OfferDetailReadDTO }) {
  const queryClient = useQueryClient();
  const checkout = useOfferCheckout(offer.id);
  const tracker = useCheckoutAttemptTracker<OfferCheckoutRequestDTO>();
  const inFlight = useRef(false);
  const focusRef = useRef<HTMLHeadingElement>(null);
  const [consents, setConsents] = useState<Record<ConsentKey, boolean>>({
    acceptTerms: false,
    acceptDigitalFinalSale: false,
    acceptCashTerms: false,
  });
  const [consentErrors, setConsentErrors] = useState<Partial<Record<ConsentKey, string>>>({});
  const [problem, setProblem] = useState<Extract<OfferCheckoutErrorOutcome, { retireKey: boolean }> | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const [phoneRequired, setPhoneRequired] = useState(false);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | undefined>(undefined);
  const [lastBody, setLastBody] = useState<OfferCheckoutRequestDTO>(OFFER_CHECKOUT_BODY);

  useEffect(() => {
    if (phase.kind !== "editing" && phase.kind !== "submitting") focusRef.current?.focus();
  }, [phase.kind]);

  async function submit(body: OfferCheckoutRequestDTO) {
    if (inFlight.current) return;
    inFlight.current = true;
    setProblem(null);
    setLastBody(body);
    setPhase({ kind: "submitting" });
    try {
      const key = tracker.keyFor(body);
      const result = adaptCheckoutRead(await checkout.mutateAsync({ key, body }));
      tracker.retire();
      if (result.next === "online-redirect") {
        setPhase({ kind: "redirecting", result });
        followPaymentRedirect(result.payment!.redirectUrl!);
      } else {
        setPhase({ kind: "placed", result });
      }
    } catch (error) {
      const outcome = describeOfferCheckoutError(error);
      if (outcome.kind === "uncertain") {
        setPhase({ kind: "uncertain", message: outcome.message });
      } else if (outcome.kind === "payment-not-started") {
        tracker.retire();
        void queryClient.invalidateQueries({ queryKey: offerKeys.root });
        setPhase({ kind: "payment-not-started", message: outcome.message, orderId: outcome.orderId, orderNumber: outcome.orderNumber });
      } else if (outcome.kind === "already-active") {
        tracker.retire();
        setPhase({ kind: "already-active", message: outcome.message, resumeUrl: outcome.resumeUrl });
      } else {
        if (outcome.retireKey) tracker.retire();
        if (outcome.refetchOffer) void queryClient.invalidateQueries({ queryKey: offerKeys.detail(offer.id) });
        if (outcome.refetchAuth) void queryClient.invalidateQueries({ queryKey: AUTH_SESSION_QUERY_KEY });
        if (outcome.kind === "phone-required") {
          setPhoneRequired(true);
          setPhoneError(outcome.message);
        } else {
          setProblem(outcome);
        }
        setPhase({ kind: "editing" });
      }
    } finally {
      inFlight.current = false;
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const errors: Partial<Record<ConsentKey, string>> = {};
    if (!consents.acceptTerms) errors.acceptTerms = "Please accept the terms of sale to check out.";
    if (!consents.acceptDigitalFinalSale) errors.acceptDigitalFinalSale = "Please confirm you understand that digital files are final sale.";
    setConsentErrors(errors);
    const missingPhone = phoneRequired && phone.trim() === "";
    if (missingPhone) setPhoneError(OFFER_PHONE_MISSING);
    if (Object.keys(errors).length > 0 || missingPhone) return;
    void submit(checkoutBody(phoneRequired, phone));
  }

  const heading = (text: string) => (
    <h3 ref={focusRef} tabIndex={-1} className="font-headline text-headline-md text-on-surface outline-none">
      {text}
    </h3>
  );
  const orderLink = (orderId: string | null) =>
    orderId ? (
      <Link href={`/account/orders/${encodeURIComponent(orderId)}`} className={ACCOUNT_TEXT_LINK}>
        View order
      </Link>
    ) : (
      <Link href="/account/orders" className={ACCOUNT_TEXT_LINK}>
        View your orders
      </Link>
    );

  let content;
  if (phase.kind === "redirecting") {
    content = (
      <div role="status" className="flex flex-col items-start gap-3">
        <p className="text-body-md text-on-surface">
          Order <span className="font-semibold">{phase.result.orderNumber}</span> is awaiting payment. Taking you to the
          payment page…
        </p>
        <a href={phase.result.payment?.redirectUrl ?? ""} className={ACCOUNT_TEXT_LINK}>
          Continue to payment
        </a>
      </div>
    );
  } else if (phase.kind === "placed") {
    content = (
      <div className="flex flex-col items-start gap-3">
        {heading("Your order is awaiting payment")}
        <p className="text-body-md text-on-surface">
          Order <span className="font-semibold">{phase.result.orderNumber}</span>, total{" "}
          <span className="font-semibold">
            {formatMoney({ amount_cents: phase.result.total.amountCents, currency: phase.result.total.currency })}
          </span>
          .
        </p>
        {phase.result.next === "online-await-contact" ? (
          <AwaitAdminContactNotice holdExpiresAt={phase.result.payment?.holdExpiresAt ?? null} />
        ) : (
          <p
            role="alert"
            className="rounded-card border border-warning-outline bg-warning-container p-4 text-body-md text-on-warning-container"
          >
            The payment page isn&apos;t available right now, so nothing has been charged. You can retry the payment
            from the order page.
          </p>
        )}
        {orderLink(phase.result.orderId)}
      </div>
    );
  } else if (phase.kind === "payment-not-started") {
    content = (
      <div className="flex flex-col items-start gap-3">
        {heading("Payment not started")}
        <p className="text-body-md text-on-surface">{phase.message}</p>
        {phase.orderNumber && (
          <p className="text-body-md text-on-surface">
            Order number <span className="font-semibold">{phase.orderNumber}</span>
          </p>
        )}
        <p className="text-body-md text-on-surface-variant">You can retry the payment from the order page.</p>
        {orderLink(phase.orderId)}
      </div>
    );
  } else if (phase.kind === "already-active") {
    content = (
      <div className="flex flex-col items-start gap-3">
        {heading("Payment already in progress")}
        <p className="text-body-md text-on-surface">{phase.message}</p>
        {phase.resumeUrl ? (
          <Button type="button" onClick={() => followPaymentRedirect(phase.resumeUrl!)}>
            Continue to payment
          </Button>
        ) : null}
        {orderLink(null)}
      </div>
    );
  } else if (phase.kind === "uncertain") {
    content = (
      <div className="flex flex-col items-start gap-3">
        {heading("Checking your order")}
        <p role="alert" className="text-body-md text-on-surface">
          {phase.message}
        </p>
        <Button type="button" onClick={() => void submit(lastBody)}>
          Try again
        </Button>
      </div>
    );
  } else {
    const submitting = phase.kind === "submitting";
    content = (
      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
        <p className="text-body-md text-on-surface">
          Agreed price:{" "}
          <span className="font-label text-headline-md font-bold text-primary">
            {offer.agreed_amount ? formatMoney(offer.agreed_amount) : formatMoney(offer.current_amount)}
          </span>
          . If the shop&apos;s price is lower when you check out, you pay the lower price. Paid online; the digital
          file is delivered by email after payment.
        </p>
        {offer.checkout_expires_at && (
          <p className="text-body-md text-on-surface-variant">
            Check out by{" "}
            <time dateTime={offer.checkout_expires_at}>{formatOrderDateTime(offer.checkout_expires_at)}</time> to keep
            this price.
          </p>
        )}
        {problem && (
          <div className="flex flex-col items-start gap-2">
            <Alert variant="error" message={problem.message} />
            {problem.kind === "session-expired" && (
              <Link href={buildLoginRedirectPath(`/account/offers/${offer.id}`)} className={ACCOUNT_TEXT_LINK}>
                Sign in again
              </Link>
            )}
            {problem.kind === "verify-email" && (
              <Link href="/verify-email/resend" className={ACCOUNT_TEXT_LINK}>
                Resend the verification email
              </Link>
            )}
            {problem.kind === "owned" && orderLink(null)}
          </div>
        )}
        {phoneRequired && (
          <TextField
            label="Contact phone"
            hint="A Lebanese number, for example 70 123 456. We'll contact you on it to arrange payment."
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            maxLength={MAX_CONTACT_PHONE}
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              setPhoneError(undefined);
            }}
            error={phoneError}
            disabled={submitting}
          />
        )}
        <ConsentCheckboxGroup
          showDigital
          showCash={false}
          values={consents}
          onChange={(key, checked) => {
            setConsents((current) => ({ ...current, [key]: checked }));
            setConsentErrors((current) => ({ ...current, [key]: undefined }));
          }}
          errors={consentErrors}
          disabled={submitting}
        />
        <div>
          <Button type="submit" size="lg" isLoading={submitting} disabled={submitting}>
            Place order — pay by transfer
          </Button>
        </div>
      </form>
    );
  }

  return (
    <section
      aria-labelledby="offer-checkout-heading"
      className="flex flex-col gap-4 rounded-card border-2 border-primary/40 bg-surface-container-lowest p-5 shadow-sm tablet:p-6"
    >
      <h2
        id="offer-checkout-heading"
        className="flex items-center gap-2 font-headline text-headline-md text-on-surface"
      >
        <Icon name="shopping-cart" className="h-5 w-5 shrink-0 text-primary" />
        Check out at the agreed price
      </h2>
      {content}
    </section>
  );
}
