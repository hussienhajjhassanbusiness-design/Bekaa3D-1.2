from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from app.core.phone import InvalidPhoneNumberError, normalise_phone
from app.engagement.domain.enums import ContactMessageStatus
from app.engagement.domain.exceptions import (
    InvalidContactDetailsError,
    InvalidContactMessageTransitionError,
)

NAME_MAX = 100
EMAIL_MAX = 254
PHONE_MAX = 32
SUBJECT_MAX = 200
MESSAGE_MAX = 5000
# VS-045 (ADR-047): what an anonymised account's messages keep in place of what they said.
ANONYMISED_NAME = "Deleted customer"
ANONYMISED_MESSAGE = "[deleted]"

_ORDER = list(ContactMessageStatus)


@dataclass(frozen=True)
class ContactDetails:
    """What a visitor submits; trimmed, with blank optionals as None (FR-16)."""

    name: str
    email: str
    phone: str | None
    subject: str | None
    message: str

    @classmethod
    def of(
        cls, *, name: str, email: str, phone: str | None, subject: str | None, message: str
    ) -> "ContactDetails":
        details = cls(
            name=name.strip(),
            email=email.strip(),
            phone=e164_or_raw((phone or "").strip()) or None,
            subject=(subject or "").strip() or None,
            message=message.strip(),
        )
        details._check()
        return details

    def _check(self) -> None:
        problems = []
        if not 1 <= len(self.name) <= NAME_MAX:
            problems.append("name")
        if not 3 <= len(self.email) <= EMAIL_MAX or "@" not in self.email[1:]:
            problems.append("email")
        if self.phone is not None and not is_e164(self.phone):
            problems.append("phone")
        if self.subject is not None and len(self.subject) > SUBJECT_MAX:
            problems.append("subject")
        if not 1 <= len(self.message) <= MESSAGE_MAX:
            problems.append("message")
        if problems:
            raise InvalidContactDetailsError(problems)


@dataclass
class ContactMessage:
    """A visitor enquiry from the contact form (glossary: Contact Message)."""

    id: UUID
    name: str
    email: str
    phone: str | None
    subject: str | None
    message: str
    status: ContactMessageStatus
    created_at: datetime
    updated_at: datetime
    user_id: UUID | None = None
    order_id: UUID | None = None


@dataclass(frozen=True)
class ProblemReport:
    """A customer's "Report a problem" on their order (VS-029b, ADR-041). No phone: the
    order carries it. The name falls back to the email's local part, which fits NAME_MAX."""

    user_id: UUID
    order_id: UUID
    order_number: str
    name: str
    email: str
    message: str

    @classmethod
    def of(
        cls,
        *,
        user_id: UUID,
        order_id: UUID,
        order_number: str,
        recipient_name: str | None,
        email: str,
        message: str,
    ) -> "ProblemReport":
        name = (recipient_name or "").strip() or email.rpartition("@")[0]
        report = cls(user_id, order_id, order_number, name[:NAME_MAX], email, message.strip())
        if not 1 <= len(report.message) <= MESSAGE_MAX:
            raise InvalidContactDetailsError(["message"])
        return report

    @property
    def subject(self) -> str:
        return f"Problem with order {self.order_number}"


def problem_report_notification(report: ProblemReport, message_id: UUID) -> dict[str, str]:
    """For each administrator: ids and the order number only, never the body or sender."""
    return {
        "event": "order.problem_reported",
        "order_id": str(report.order_id),
        "order_number": report.order_number,
        "contact_message_id": str(message_id),
        "title": f"Problem reported on order {report.order_number}",
    }


def can_transition(current: ContactMessageStatus, target: ContactMessageStatus) -> bool:
    """Forward only, skips allowed (VS-033 Q6); staying put is a no-op, not a move."""
    return _ORDER.index(target) >= _ORDER.index(current)


def check_transition(current: ContactMessageStatus, target: ContactMessageStatus) -> None:
    if not can_transition(current, target):
        raise InvalidContactMessageTransitionError(current, target)


def e164_or_raw(phone: str) -> str:
    """Stored as E.164 since ADR-038 d24; a bad spelling is kept for `_check` to refuse."""
    try:
        return normalise_phone(phone)
    except InvalidPhoneNumberError:
        return phone


def is_e164(phone: str) -> bool:
    try:
        return normalise_phone(phone) == phone
    except InvalidPhoneNumberError:
        return False
