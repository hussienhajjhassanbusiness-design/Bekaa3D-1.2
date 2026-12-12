import re

import phonenumbers
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.core.phone import (
    E164_PATTERN,
    InvalidPhoneNumberError,
    canonical_phone,
    normalise_phone,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        # The three spellings VS-028 must match to one hash.
        ("+961 3 123 456", "+9613123456"),
        ("03123456", "+9613123456"),
        ("9613123456", "+9613123456"),
        ("00961 3 123 456", "+9613123456"),
        ("+961 03 123 456", "+9613123456"),
        ("(03) 123-456", "+9613123456"),
        ("03.123.456", "+9613123456"),
        ("  03 123 456  ", "+9613123456"),
        ("71 123 456", "+96171123456"),
        ("+961 71 123 456", "+96171123456"),
        ("96181123456", "+96181123456"),
        ("076 123 456", "+96176123456"),
        ("01 234 567", "+9611234567"),
        ("07 123 456", "+9617123456"),
        # A 09 landline that happens to start 961 is not a country code.
        ("09 612 345", "+9619612345"),
        ("9612345", "+9619612345"),
    ],
)
def test_lebanese_spellings_normalise_to_e164(raw: str, expected: str) -> None:
    assert normalise_phone(raw) == expected
    assert E164_PATTERN.fullmatch(expected)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("+33 6 12 34 56 78", "+33612345678"),
        ("0033 6 12 34 56 78", "+33612345678"),
        ("+33 06 12 34 56 78", "+33612345678"),
        ("+1 (202) 555-0143", "+12025550143"),
        ("+1.202.555.0143", "+12025550143"),
        ("+44 7911 123456", "+447911123456"),
        ("+44 07911 123456", "+447911123456"),
        ("+971 50 123 4567", "+971501234567"),
        ("+39 06 1234 5678", "+390612345678"),  # Italy keeps its leading zero
        ("+49 1512 3456789", "+4915123456789"),
    ],
)
def test_foreign_spellings_normalise_to_e164(raw: str, expected: str) -> None:
    assert normalise_phone(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "   ",
        "call me",
        "03 123 45",
        "03 123 4567 8",
        "02 123 456",
        "0 123 456",
        "61 123 456",
        "+961 71 123 4567",
        "03+123456",
        "++9613123456",
        "03_123_456",
        "0" * 40,
        "٠٣١٢٣٤٥٦",
        "+33 6 12",
        "+1 202 555 01434",
        "+999 123 456 789",
        "+0 612 345 678",
        "+1 800 FLOWERS",
        "+1 202 555 0143 ext 5",
        # A foreign number without its code is read as Lebanese, and is not one.
        "06 12 34 56 78",
    ],
)
def test_refuses_invalid_or_malformed(raw: str) -> None:
    with pytest.raises(InvalidPhoneNumberError):
        normalise_phone(raw)


@pytest.mark.parametrize("raw", [None, 3123456, b"03123456"])
def test_refuses_a_non_string(raw: object) -> None:
    with pytest.raises(InvalidPhoneNumberError):
        normalise_phone(raw)


def test_error_never_echoes_the_number() -> None:
    with pytest.raises(InvalidPhoneNumberError) as caught:
        normalise_phone("+33 6 12")
    assert "612" not in str(caught.value)


@pytest.mark.parametrize("raw", ["03 123 456", "+33 6 12 34 56 78", "+44 7911 123456"])
def test_normalising_is_idempotent(raw: str) -> None:
    once = normalise_phone(raw)
    assert normalise_phone(once) == once
    assert canonical_phone(once) == once


@pytest.mark.parametrize("region", sorted(phonenumbers.SUPPORTED_REGIONS))
def test_every_countrys_example_mobile_and_landline_is_accepted(region: str) -> None:
    """The country picker lists every region; each must be able to submit a number."""
    examples = [
        phonenumbers.example_number_for_type(region, kind)
        for kind in (phonenumbers.PhoneNumberType.MOBILE, phonenumbers.PhoneNumberType.FIXED_LINE)
    ]
    found = [n for n in examples if n is not None]
    assert found, region
    for number in found:
        e164 = phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164)
        international = phonenumbers.format_number(
            number, phonenumbers.PhoneNumberFormat.INTERNATIONAL
        )
        assert normalise_phone(international) == e164
        assert normalise_phone(e164) == e164
        assert E164_PATTERN.fullmatch(e164)


# --------------------------------------------------------------------------
# Numbers stored before ADR-038 d24 (Lebanese only, a home-grown parser)
# --------------------------------------------------------------------------

_LEGACY_NATIONAL = re.compile(r"[13-9][0-9]{6}|[78][0-9]{7}")


def _legacy(raw: str) -> str | None:
    """Frozen copy of the pre-ADR-038-d24 `normalise_lebanese_phone`: the oracle for what
    every stored Lebanese number, and so every stored phone hash, was computed from."""
    text = raw.strip()
    if len(text) > 32 or re.fullmatch(r"\+?[0-9 ().\-]+", text) is None:
        return None
    digits = re.sub(r"[^0-9]", "", text)

    def strip(national: str) -> str:
        return national[1:] if national.startswith("0") else national

    if text.startswith("+"):
        national = strip(digits[3:]) if digits.startswith("961") else None
    elif digits.startswith("00"):
        national = strip(digits[5:]) if digits[2:5] == "961" else None
    elif digits.startswith("961") and len(digits) - 3 in (7, 8, 9):
        national = strip(digits[3:])
    else:
        national = strip(digits)
    if national is None or _LEGACY_NATIONAL.fullmatch(national) is None:
        return None
    return f"+961{national}"


_LEGACY_SHAPES = ("{n}", "0{n}", "+961{n}", "+961 0{n}", "961{n}", "00961{n}", "+961-{n}")
_PREFIXES = [*"13456789", *(f"{a}{b}" for a in "78" for b in range(10))]


@pytest.mark.parametrize("prefix", _PREFIXES)
@pytest.mark.parametrize("shape", _LEGACY_SHAPES)
def test_every_lebanese_range_spells_as_it_did_before(prefix: str, shape: str) -> None:
    national = (prefix + "1234567")[: 7 if len(prefix) == 1 else 8]
    raw = shape.format(n=national)
    expected = _legacy(raw)
    assert expected is not None
    assert normalise_phone(raw) == expected
    assert canonical_phone(expected) == expected


@given(
    national=st.from_regex(_LEGACY_NATIONAL, fullmatch=True),
    shape=st.sampled_from(_LEGACY_SHAPES),
)
def test_any_lebanese_number_the_old_parser_took_gives_the_same_e164(
    national: str, shape: str
) -> None:
    """So a stored number re-spelled now hashes to the hash its cash orders carry."""
    raw = shape.format(n=national)
    expected = _legacy(raw)
    if expected is not None:
        assert normalise_phone(raw) == expected


@given(st.text(alphabet="+0123456789 ().-", max_size=20))
def test_never_accepts_a_spelling_the_old_parser_read_differently(raw: str) -> None:
    expected = _legacy(raw)
    try:
        got = normalise_phone(raw)
    except InvalidPhoneNumberError:
        return
    if expected is not None:
        assert got == expected


@pytest.mark.parametrize("stored", ["+9613123456", "+96171123456", "+96178123456", "+9618123456"])
def test_a_stored_lebanese_number_is_its_own_canonical_form(stored: str) -> None:
    assert canonical_phone(stored) == stored
    assert normalise_phone(stored) == stored


@pytest.mark.parametrize("raw", ["+961 3 123 456", "03123456", "", "+"])
def test_canonical_phone_refuses_what_is_not_stored_e164(raw: str) -> None:
    with pytest.raises(InvalidPhoneNumberError):
        canonical_phone(raw)


def test_canonical_phone_drops_a_trunk_zero() -> None:
    assert canonical_phone("+96103123456") == "+9613123456"


@pytest.mark.parametrize(
    "raw", ["0003123456", "+961 00 3123456", "+961 000 71 123 456", "00961 00 3123456"]
)
def test_extra_leading_zeros_are_refused_not_respelled(raw: str) -> None:
    """Money review: these once came out `+96100…`, which `hash_phone` refused with a 500."""
    with pytest.raises(InvalidPhoneNumberError):
        normalise_phone(raw)


@given(
    st.text(alphabet="+0123456789 ", max_size=22)
    | st.builds(
        lambda zeros, national: zeros + national,
        st.sampled_from(["", "0", "00", "000", "+961 0", "+961 00", "00961 00"]),
        st.from_regex(_LEGACY_NATIONAL, fullmatch=True),
    )
)
def test_every_accepted_number_is_hashable(raw: str) -> None:
    """Whatever `normalise_phone` returns is canonical, so `hash_phone` never raises on it."""
    try:
        e164 = normalise_phone(raw)
    except InvalidPhoneNumberError:
        return
    assert canonical_phone(e164) == e164
