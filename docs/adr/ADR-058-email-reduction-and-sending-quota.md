# ADR-058: Fewer emails, a daily admin digest, and a sending quota the outbox respects

**Status:** Accepted (2026-12-12).
**Date:** 2026-12-12
**Source basis:** Owner's email audit and decision of 2026-12-12. Production sends through Resend's free plan (100 emails a day, 3,000 a month); a busy day of order steps and payment alerts could use the day's allowance before a customer's verification email.
**Amends:** SRS §16.1 (the email catalogue) and §16.2; [ADR-035](ADR-035-offer-negotiation.md) d3 (the reminder email) and d7 (who is told); the alert delivery in [`payment-recovery.md`](../payment-recovery.md) (VS-024 plan 3.5); VS-029's one email per step ([`fulfillment.md`](../fulfillment.md)).

## Context

Every order step, every offer move and every payment alert was an email as well as an in-app notification. On the manual provider (ADR-049) each new order also emailed every administrator a `manual_payment_due` alert. Nothing counted what was sent, and a provider refusal for quota (`429`) used up one of the row's five attempts, so a day over quota could fail verification and password-reset emails for good.

## Decision

1. **The customer email catalogue (SRS §16.1).** Still emailed: verification and its resend, password reset, order placed (cash: `order_cash_placed`; transfer: `order_awaiting_payment`), payment confirmed, digital file sent, order cancelled, refund issued, refund cancelled, checkout expired, the cash-handover receipt (`order_delivered` / `order_picked_up` sent by the handover), ready for pickup, offer countered (by the administrator), and offer accepted **when the administrator accepted**.
2. **In-app only.** Order ready (`order.ready_to_ship`), shipped, and delivered / picked up on an online (transfer or provider) order; offer rejected; offer expiring soon; offer accepted by the customer. The in-app notification is unchanged in each case. A cash order's delivered / picked up step is reached only by the handover, so its receipt email stays.
3. **Administrator alerts are in-app, plus a daily digest.** `payment.alert.<kind>` notifications are unchanged, but `admin_payment_alert` emails go out only for `chargeback`, `chargeback_excess` and `refund_integrity`, immediately as before: money has left, or the refund ledger disagrees with itself, and that cannot wait a day. `chargeback_excess` is the same chargeback event (the bank took more than was left) and follows it. If an administrator's in-app notification fails, that administrator is emailed instead: several kinds are raised once ever, and would otherwise reach nobody. These emails get no share of the month's reserve (d7): from 95 % of the month they wait for the next one, as the owner set the reserve for verification and reset only.
4. **The digest.** Job `send_admin_digest`, from 06:00 UTC (08:00 or 09:00 in Lebanon) and hourly after it so a missed run catches up the same day, one `admin_email_digest` email per active, verified administrator: transfer orders waiting (the `awaiting_confirmation` work list's count), that administrator's open alerts (their unread `payment.alert.*` notifications) and the line "Emails this month: X / limit · today: Y / limit". It is skipped for an administrator when nothing is waiting, nothing is open and the month is below `email_warn_percent`: an empty digest would spend quota to say nothing. It is not queued at all while the outbox is held back (a limit reached, or the month in its reserve): it would wait and go out stale; the in-app notices (d6) say why. An `email.digest_sent` audit row per UTC day, under an advisory lock, makes a second run that day a no-op.
5. **The counter.** Three settings (registry, admin Settings page), all integers, internal: `email_monthly_limit` (default 1,000, 20 to 1,000,000, so the 5 % reserve is at least one email), `email_daily_limit` (default 100, 1 to 100,000) and `email_warn_percent` (default 80, 1 to 94). Usage is the number of outbox rows `sent` in the current UTC month and UTC day (Resend's quotas are counted per day and month too), read through the new partial index `ix_email_outbox_sent_at`. `GET /api/v1/admin/to-do` gains `emails` (`sent_this_month`, `monthly_limit`, `sent_today`, `daily_limit`) for the "To do" page's tile "Emails this month: X / limit · today: Y / limit".
6. **Usage notices.** When the month's sent count reaches `email_warn_percent`, and again at 95 %, every active, verified administrator gets one in-app `account` notification, `payload.event = "email.quota_warning"` (`threshold_percent`, `sent`, `limit`, `period`). An `email.quota_warning` audit row per month and threshold, under an advisory lock, makes each one once a month. Notices are in-app only: emailing about running out of email would spend what is running out.
7. **The outbox respects the limits.** At the start of each tick `dispatch_outbox` reads both counts and both limits, and counts its own sends as it goes:
   - the day's or the month's limit reached: nothing is claimed. Rows stay `pending` with their attempts and `send_after` untouched, and go out once the next UTC day or month starts;
   - the last 5 % of the month (at or above 95 % of `email_monthly_limit`) is reserved for `verification_email` and `password_reset_email`: only they are claimed;
   - otherwise claims stay oldest first, whatever the template. Putting sign-up and reset first would let a flood of reset requests (rate-limited per IP, not globally) hold every payment and refund email back.

   The count is per tick, not locked: two workers ticking together could overshoot by one batch (20). V1 runs one worker and arq's cron `unique` runs one tick at a time.
8. **A provider `429` defers.** Resend's `429` becomes `EmailRateLimitedError`: the row stays `pending`, its attempt count is unchanged, `send_after` moves to the next UTC day for `daily_quota_exceeded` or the next UTC month for `monthly_quota_exceeded`, but never more than an hour ahead (the provider's window may not be the calendar's, so it is probed hourly), otherwise `Retry-After` (1 second to 1 hour, 60 seconds when absent), and the tick stops. Every other failure keeps its retry and backoff.

## Consequences

+ A typical order now sends two or three emails instead of five or six, and a manual order no longer emails every administrator.
+ Verification and password reset keep a share of the month, and no email loses an attempt to a quota.
+ The administrator sees the usage on the "To do" page and in the digest, and is told in-app before the month runs out.
- An administrator who does not open the admin pages learns of a transfer order the next morning, not at once. The in-app notification is immediate.
- At the daily limit, verification and reset wait for the next UTC day like everything else; only the monthly limit has a reserve. Raise `email_daily_limit` if the provider's plan allows more.
- A chargeback or refund-integrity email raised in the month's reserve waits for the next month; the in-app notification is immediate.
- Pending rows from before this change keep their templates (`order_ready`, `order_shipped`, `offer_rejected`, ...) and are still sent once.
