"""Phone numbers from any country, normalised to E.164 (BR-078, ADR-038 d24). Pure, so any
domain may use it: every phone field and the cash phone hash must agree on one spelling."""

import re

import phonenumbers

DEFAULT_REGION = "LB"
LEBANON_COUNTRY_CODE = 961
E164_PATTERN = re.compile(r"\+[1-9][0-9]{6,14}")
INPUT_MAX = 32

_ALLOWED = re.compile(r"\+?[0-9 ().\-]+")
# Lebanese ranges accepted before ADR-038 d24 that libphonenumber calls invalid: kept, so
# no number a customer already saved, or the next one in that range, is refused.
_LEGACY_LEBANESE = re.compile(r"[13-9][0-9]{6}|[78][0-9]{7}")


class InvalidPhoneNumberError(ValueError):
    """Never carries the number itself, which is personal data."""

    def __init__(self) -> None:
        super().__init__("must be a phone number with its country code, e.g. +961 3 123 456")


def normalise_phone(raw: object) -> str:
    """`+961 3 123 456`, `03123456`, `00961…` all give `+9613123456`; `+33 6 12 34 56 78`
    gives `+33612345678`. Without a `+` or `00` the number is read as Lebanese."""
    if not isinstance(raw, str):
        raise InvalidPhoneNumberError()
    text = raw.strip()
    if len(text) > INPUT_MAX or _ALLOWED.fullmatch(text) is None:
        raise InvalidPhoneNumberError()
    number = _parse(text, DEFAULT_REGION)
    if not (phonenumbers.is_valid_number(number) or _legacy_lebanese(number)):
        raise InvalidPhoneNumberError()
    e164 = _e164(number)
    if canonical_phone(e164) != e164:  # so `hash_phone` takes every number this returns
        raise InvalidPhoneNumberError()
    return e164


def canonical_phone(e164: str) -> str:
    """A stored number's one spelling, validity not judged again: a metadata update in
    `phonenumbers` must not lock a saved address out of checkout."""
    if E164_PATTERN.fullmatch(e164) is None:
        raise InvalidPhoneNumberError()
    return _e164(_parse(e164, None))


def _parse(text: str, region: str | None) -> phonenumbers.PhoneNumber:
    try:
        return phonenumbers.parse(text, region)
    except phonenumbers.NumberParseException:
        raise InvalidPhoneNumberError() from None


def _legacy_lebanese(number: phonenumbers.PhoneNumber) -> bool:
    national = phonenumbers.national_significant_number(number)
    return number.country_code == LEBANON_COUNTRY_CODE and bool(
        _LEGACY_LEBANESE.fullmatch(national)
    )


def _e164(number: phonenumbers.PhoneNumber) -> str:
    e164 = phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164)
    if E164_PATTERN.fullmatch(e164) is None:
        raise InvalidPhoneNumberError()
    return e164
