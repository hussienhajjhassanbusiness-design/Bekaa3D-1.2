"""Catalog's published surface for other bounded contexts.

Another context may import from here or from `app.catalog.application.ports`,
and from nowhere else in Catalog (enforced by
`tests/unit/test_deep_architecture.py`).
"""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from fastapi import Depends
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_session
from app.catalog.api.product_image_schemas import media_url
from app.catalog.api.product_schemas import PriceRead
from app.catalog.api.storefront_schemas import ProductPromotionRead, PublicImage
from app.catalog.application.ports import CartProductReader, Product, ProductStore
from app.catalog.domain.promotions import AppliedPromotion, apply_best
from app.catalog.infrastructure.cart_product_reader import SqlCartProductReader
from app.catalog.infrastructure.models import ProductModel
from app.catalog.infrastructure.product_repository import ProductRepository
from app.catalog.infrastructure.promotion_repository import SqlPromotions
from app.catalog.infrastructure.reports import (
    ProductLabelRow,
    RatedProductRow,
    product_labels,
    top_rated_products,
)
from app.catalog.infrastructure.review_aggregates import (
    lock_product_for_reviews,
    reviewable_products,
    set_review_aggregates,
    visible_product,
)

__all__ = [
    "AppliedPromotion",
    "PriceRead",
    "ProductLabelRow",
    "ProductPromotionRead",
    "PublicImage",
    "RatedProductRow",
    "adjust_wishlist_count",
    "applied_promotions",
    "cart_product_reader",
    "lock_product_for_reviews",
    "media_url",
    "product_labels",
    "product_store",
    "reviewable_products",
    "set_review_aggregates",
    "top_rated_products",
    "visible_product",
]


async def adjust_wishlist_count(session: AsyncSession, product_id: UUID, delta: int) -> None:
    """`delta` is +1 or -1, from a caller that already confirmed a real state
    change. Runs in the caller's transaction and does not commit - same shape
    as `app.engagement.public.create_notification`.

    No visibility filter: a decrement must land even if the product went
    non-public between add and remove (VS-038 plan §3/§10 Q6).
    """
    await session.execute(
        update(ProductModel)
        .where(ProductModel.id == product_id)
        .values(wishlist_count=ProductModel.wishlist_count + delta)
    )


async def product_store(session: AsyncSession = Depends(get_session)) -> ProductStore:
    """A `ProductStore` bound to the request's session, for a FastAPI route in
    another context to depend on - the same shape `identity.public.current_user`
    already uses to hand out Identity's own session-bound state."""
    return ProductRepository(session)


async def cart_product_reader(session: AsyncSession = Depends(get_session)) -> CartProductReader:
    """A `CartProductReader` bound to the request's session, for the cart (VS-022) and,
    later, checkout's revalidation (VS-023)."""
    return SqlCartProductReader(session)


async def applied_promotions(
    session: AsyncSession, products: Sequence[Product]
) -> dict[UUID, AppliedPromotion]:
    """The promotion behind each product's price now, keyed by product id; products at list
    price are absent. The storefront's and the cart's rule (ADR-051 d2)."""
    if not products:
        return {}
    now = datetime.now(UTC)
    promotions = await SqlPromotions(session).active_at(now)
    found: dict[UUID, AppliedPromotion] = {}
    for product in products:
        applied = apply_best(
            product_id=product.id,
            product_type=product.type,
            list_price_cents=product.attributes.price_cents,
            currency=product.attributes.currency,
            promotions=promotions,
            now=now,
        )
        if applied is not None:
            found[product.id] = applied
    return found
