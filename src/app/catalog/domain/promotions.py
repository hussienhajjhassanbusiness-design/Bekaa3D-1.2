"""Seasonal promotions: administrator-created price campaigns (ADR-051, SRS 3.13).
The only place a promotional price is worked out; cart, checkout and the storefront read it
through the catalogue. Offers never do: they stay on the list price (BR-090)."""

from dataclasses import dataclass, replace
from datetime import datetime
from enum import StrEnum
from uuid import UUID

from app.catalog.domain.enums import ProductType
from app.core.text import has_control_characters

MAX_NAME_LENGTH = 80
MAX_BADGE_LENGTH = 24
MAX_SELECTED_PRODUCTS = 200
MAX_PERCENTAGE = 90  # BR-152: a promotion never gives a product away.
MAX_FIXED_DISCOUNT_CENTS = 100_000_000  # $1,000,000: a guard against a typo, not a policy.
CURRENCY = "USD"  # ADR-008: the shop's one currency; a fixed discount names it.


class DiscountType(StrEnum):
    PERCENTAGE = "percentage"
    FIXED = "fixed"


class PromotionScope(StrEnum):
    ALL = "all"
    PHYSICAL = "physical"
    STL = "stl"
    SELECTED = "selected"


class PromotionStatus(StrEnum):
    """Derived from `active` and the window, never stored."""

    SCHEDULED = "scheduled"
    ACTIVE = "active"
    ENDED = "ended"
    INACTIVE = "inactive"


@dataclass(frozen=True)
class PromotionFields:
    """Everything an administrator sets; validated as a whole by `validate_promotion`."""

    name: str
    discount_type: DiscountType
    discount_value: int
    scope: PromotionScope
    product_ids: frozenset[UUID]
    starts_at: datetime
    ends_at: datetime
    active: bool
    badge_text: str | None = None
    currency: str | None = None  # set by `normalized`: CURRENCY for `fixed`, else None


@dataclass(frozen=True)
class Promotion:
    id: UUID
    fields: PromotionFields
    created_at: datetime
    updated_at: datetime

    def status(self, now: datetime) -> PromotionStatus:
        f = self.fields
        if not f.active:
            return PromotionStatus.INACTIVE
        if now < f.starts_at:
            return PromotionStatus.SCHEDULED
        if now >= f.ends_at:
            return PromotionStatus.ENDED
        return PromotionStatus.ACTIVE

    def covers(self, product_id: UUID, product_type: ProductType) -> bool:
        scope = self.fields.scope
        if scope is PromotionScope.ALL:
            return True
        if scope is PromotionScope.PHYSICAL:
            return product_type is ProductType.PHYSICAL
        if scope is PromotionScope.STL:
            return product_type is ProductType.STL
        return product_id in self.fields.product_ids


@dataclass(frozen=True)
class AppliedPromotion:
    """The one promotion behind a product's price right now."""

    promotion: Promotion
    list_price_cents: int
    price_cents: int


def discounted_cents(list_price_cents: int, discount_type: DiscountType, value: int) -> int:
    """The price after one discount, rounded half up to a cent; may be 0 or below."""
    if discount_type is DiscountType.PERCENTAGE:
        return list_price_cents - (list_price_cents * value + 50) // 100
    return list_price_cents - value


def _price_under(promotion: Promotion, list_price_cents: int, currency: str) -> int | None:
    """The promotional price, or None when this promotion does not apply (BR-152, BR-153)."""
    f = promotion.fields
    if f.discount_type is DiscountType.FIXED and f.currency != currency:
        return None
    price = discounted_cents(list_price_cents, f.discount_type, f.discount_value)
    return price if 0 < price < list_price_cents else None


def apply_best(
    *,
    product_id: UUID,
    product_type: ProductType,
    list_price_cents: int,
    currency: str,
    promotions: list[Promotion],
    now: datetime,
) -> AppliedPromotion | None:
    """BR-154: the one promotion giving the lowest price (ties: ending first, then lowest
    id), or None. One that would not lower the price, or would bring it to 0, is skipped."""
    best: tuple[int, datetime, UUID, Promotion] | None = None
    for promotion in promotions:
        if promotion.status(now) is not PromotionStatus.ACTIVE:
            continue
        if not promotion.covers(product_id, product_type):
            continue
        price = _price_under(promotion, list_price_cents, currency)
        if price is None:
            continue
        key = (price, promotion.fields.ends_at, promotion.id, promotion)
        if best is None or key[:3] < best[:3]:
            best = key
    if best is None:
        return None
    return AppliedPromotion(
        promotion=best[3], list_price_cents=list_price_cents, price_cents=best[0]
    )


def _clean(text: str | None) -> str | None:
    return None if text is None else text.strip()


def normalized(fields: PromotionFields) -> PromotionFields:
    """Trimmed text, an empty badge as none, and the currency a fixed discount is in."""
    fixed = fields.discount_type is DiscountType.FIXED
    return replace(
        fields,
        name=_clean(fields.name) or "",
        badge_text=_clean(fields.badge_text) or None,
        currency=CURRENCY if fixed else None,
    )


def validate_promotion(fields: PromotionFields) -> dict[str, str]:
    """Field -> reason for every broken rule; empty when the promotion is valid.
    Expects `normalized` fields."""
    errors: dict[str, str] = {}
    if not fields.name:
        errors["name"] = "must not be blank"
    elif len(fields.name) > MAX_NAME_LENGTH:
        errors["name"] = f"must be at most {MAX_NAME_LENGTH} characters"
    elif has_control_characters(fields.name):
        errors["name"] = "must not contain control characters"
    badge = fields.badge_text
    if badge is not None:
        if len(badge) > MAX_BADGE_LENGTH:
            errors["badge_text"] = f"must be at most {MAX_BADGE_LENGTH} characters"
        elif has_control_characters(badge):
            errors["badge_text"] = "must not contain control characters"
    if fields.discount_type is DiscountType.PERCENTAGE:
        if not 1 <= fields.discount_value <= MAX_PERCENTAGE:
            errors["discount_value"] = (
                f"a percentage must be a whole number from 1 to {MAX_PERCENTAGE}"
            )
    elif not 1 <= fields.discount_value <= MAX_FIXED_DISCOUNT_CENTS:
        errors["discount_value"] = (
            f"a fixed discount must be from 1 to {MAX_FIXED_DISCOUNT_CENTS} cents"
        )
    if fields.starts_at.tzinfo is None or fields.ends_at.tzinfo is None:
        errors["starts_at"] = "must include a UTC offset"
    elif fields.starts_at >= fields.ends_at:
        errors["ends_at"] = "must be after starts_at"
    if fields.scope is PromotionScope.SELECTED:
        if not fields.product_ids:
            errors["product_ids"] = "must name at least one product for a selected scope"
        elif len(fields.product_ids) > MAX_SELECTED_PRODUCTS:
            errors["product_ids"] = f"must name at most {MAX_SELECTED_PRODUCTS} products"
    elif fields.product_ids:
        errors["product_ids"] = "must be empty unless scope is selected"
    return errors
