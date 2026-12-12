// Quick client-side shape checks for the guest forms. UX only: the server
// validates the phone for its country with libphonenumber and stores E.164
// (ADR-038 d24), and checks the email rule `3 <= len <= 254, "@" not first`.
const PHONE_PATTERN = /^\+?[0-9 ().-]{6,31}$/;
const PHONE_MIN_DIGITS = 6;

export function isPhoneShaped(value: string): boolean {
  const digits = value.replace(/[^0-9]/g, "").length;
  return PHONE_PATTERN.test(value) && digits >= PHONE_MIN_DIGITS;
}
