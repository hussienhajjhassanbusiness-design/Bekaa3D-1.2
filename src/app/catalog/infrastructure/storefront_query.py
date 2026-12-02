import re
from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Double,
    Numeric,
    Select,
    Text,
    and_,
    case,
    cast,
    func,
    literal,
    literal_column,
    or_,
    select,
    true,
    tuple_,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.catalog.domain.enums import ProductType
from app.catalog.domain.promotions import DiscountType, Promotion, PromotionScope
from app.catalog.domain.storefront import (
    MIN_FULL_TEXT_HITS,
    CategoryRef,
    CursorKey,
    FacetRef,
    PromotionCoverage,
    SearchMode,
    SearchSuggestion,
    StorefrontFilter,
    StorefrontProduct,
    StorefrontSort,
)
from app.catalog.infrastructure.models import (
    CategoryModel,
    ColourModel,
    MaterialModel,
    ProductModel,
    PromotionProductModel,
)
from app.catalog.infrastructure.product_repository import _to_domain
from app.catalog.infrastructure.visibility import listed_predicate

_Page = Select[ProductModel, CategoryModel, MaterialModel, ColourModel]
_KeyedPage = Select[ProductModel, CategoryModel, MaterialModel, ColourModel, Any]
SORT_COLUMNS: dict[StorefrontSort, Any] = {
    "-average_rating": ProductModel.average_rating,
    "-created_at": ProductModel.created_at,
}
_PRICE_SORTS = ("price", "-price")

# Measured on PG16: 0.5 admits one deleted, substituted or inserted letter (ADR-023).
WORD_SIMILARITY_THRESHOLD = 0.5
_ENGLISH: ColumnElement[Any] = literal_column("'english'::regconfig")
# A quoted lexeme in tsquery text, with '' as an escaped quote.
_LEXEME = re.compile(r"'(?:[^']|'')*'")


def _base() -> _Page:
    return (
        select(ProductModel, CategoryModel, MaterialModel, ColourModel)
        .join(CategoryModel, CategoryModel.id == ProductModel.category_id)
        .outerjoin(MaterialModel, MaterialModel.id == ProductModel.material_id)
        .outerjoin(ColourModel, ColourModel.id == ProductModel.colour_id)
        .where(listed_predicate())
        .options(defer(ProductModel.search_vector))
    )


def _discounted(promotion: Promotion) -> ColumnElement[int]:
    """`discounted_cents` in SQL; numeric so `price * percent` cannot overflow bigint."""
    f, list_price = promotion.fields, ProductModel.price_cents
    if f.discount_type is DiscountType.PERCENTAGE:
        off = func.div(cast(list_price, Numeric) * f.discount_value + 50, 100)
        return cast(list_price - off, BigInteger)
    return list_price - f.discount_value


def _covers(promotion: Promotion) -> ColumnElement[bool]:
    scope = promotion.fields.scope
    if scope is PromotionScope.ALL:
        return true()
    if scope is PromotionScope.PHYSICAL:
        return ProductModel.type == ProductType.PHYSICAL
    if scope is PromotionScope.STL:
        return ProductModel.type == ProductType.STL
    return ProductModel.id.in_(sorted(promotion.fields.product_ids))


def _price_under(promotion: Promotion) -> ColumnElement[int]:
    """The promotional price where `_price_under` in the domain gives one, else NULL."""
    price = _discounted(promotion)
    applies = [_covers(promotion), price > 0, price < ProductModel.price_cents]
    if promotion.fields.discount_type is DiscountType.FIXED:
        applies.append(ProductModel.currency == promotion.fields.currency)
    return case((and_(*applies), price))


def effective_price(promotions: Sequence[Promotion]) -> ColumnElement[int]:
    """`apply_best`'s price in SQL (CC-01), from the same active promotions the page prices
    with; LEAST skips NULLs. With none it is the bare column, so the indexes still serve."""
    if not promotions:
        return ProductModel.price_cents.expression
    prices = [_price_under(p) for p in promotions]
    return func.least(ProductModel.price_cents, *prices, type_=BigInteger)


def _term(term: str) -> ColumnElement[str]:
    return literal(term, Text)


def _tsquery(term: str) -> ColumnElement[Any]:
    return func.websearch_to_tsquery(_ENGLISH, _term(term))


def _full_text(term: str) -> ColumnElement[bool]:
    return ProductModel.search_vector.op("@@")(_tsquery(term))


def _fuzzy(term: str) -> ColumnElement[bool]:
    """`word_similarity(term, name) >= the session threshold`, served by the trigram index."""
    return _term(term).op("<%")(ProductModel.name)


def relevance(term: str) -> ColumnElement[float]:
    """Full-text hits (2 + ts_rank, which may be 0) rank above trigram-only ones (at most 1);
    name (A) outweighs description (B)."""
    rank = func.ts_rank(ProductModel.search_vector, _tsquery(term))
    score = case(
        (_full_text(term), 2 + rank), else_=func.word_similarity(_term(term), ProductModel.name)
    )
    return cast(score, Double)


def _matches(term: str, mode: SearchMode) -> ColumnElement[bool]:
    return _full_text(term) if mode is SearchMode.FULL_TEXT else or_(_full_text(term), _fuzzy(term))


def _conditions(
    filters: StorefrontFilter, mode: SearchMode, price: ColumnElement[int]
) -> list[ColumnElement[bool]]:
    exact = {
        ProductModel.type: filters.product_type,
        ProductModel.category_id: filters.category_id,
        ProductModel.material_id: filters.material_id,
        ProductModel.colour_id: filters.colour_id,
        ProductModel.is_featured: filters.featured,
    }
    where = [column == value for column, value in exact.items() if value is not None]
    if filters.price_min_cents is not None:
        where.append(price >= filters.price_min_cents)
    if filters.price_max_cents is not None:
        where.append(price <= filters.price_max_cents)
    if filters.min_rating is not None:
        where.append(ProductModel.average_rating >= filters.min_rating)
    if (coverage := filters.promotion) is not None:
        where.extend(_covered_by(coverage))
    if filters.q is not None:
        where.append(_matches(filters.q, mode))
    return where


def _covered_by(coverage: PromotionCoverage) -> list[ColumnElement[bool]]:
    if coverage.scope is PromotionScope.PHYSICAL:
        return [ProductModel.type == ProductType.PHYSICAL]
    if coverage.scope is PromotionScope.STL:
        return [ProductModel.type == ProductType.STL]
    if coverage.scope is PromotionScope.SELECTED:
        chosen = select(PromotionProductModel.product_id).where(
            PromotionProductModel.promotion_id == coverage.promotion_id,
            PromotionProductModel.deleted_at.is_(None),
        )
        return [ProductModel.id.in_(chosen)]
    return []


def _to_storefront(
    row: tuple[ProductModel, CategoryModel, MaterialModel, ColourModel],
) -> StorefrontProduct:
    product, category, material, colour = row
    return StorefrontProduct(
        product=_to_domain(product),
        category=CategoryRef(category.id, category.name, category.slug),
        material=FacetRef(material.id, material.name) if material else None,
        colour=FacetRef(colour.id, colour.name) if colour else None,
    )


def _sort_expression(sort: StorefrontSort, q: str | None, price: ColumnElement[int]) -> Any:
    if sort == "-relevance":
        if q is None:
            raise ValueError("-relevance needs a search term")
        return relevance(q)
    if sort in _PRICE_SORTS:
        return price
    return SORT_COLUMNS[sort]


def page_statement(
    *,
    limit: int,
    sort: StorefrontSort,
    filters: StorefrontFilter,
    mode: SearchMode = SearchMode.FULL_TEXT,
    after: tuple[CursorKey, UUID] | None = None,
    promotions: Sequence[Promotion] = (),
) -> _KeyedPage:
    """Keyset page tie-broken by `id`, so inserts never duplicate or skip a row. Each row
    carries its sort key last. `mode` only matters when `filters.q` is set."""
    price = effective_price(promotions)
    column = _sort_expression(sort, filters.q, price)
    stmt = _base().where(*_conditions(filters, mode, price)).add_columns(column)
    descending = sort.startswith("-")
    if after is not None:
        key, after_id = after
        pair = tuple_(column, ProductModel.id)
        bound = tuple_(literal(key, column.type), literal(after_id, postgresql.UUID(as_uuid=True)))
        # The redundant single-column bound is one the browse indexes can seek on.
        if descending:
            stmt = stmt.where(column <= key, pair < bound)
        else:
            stmt = stmt.where(column >= key, pair > bound)
    order = (column.desc(), ProductModel.id.desc()) if descending else (column, ProductModel.id)
    return stmt.order_by(*order).limit(limit)


def full_text_hits_statement(
    filters: StorefrontFilter, promotions: Sequence[Promotion] = ()
) -> Select[int]:
    """How many visible products match in full text, counted only up to the threshold."""
    conditions = _conditions(filters, SearchMode.FULL_TEXT, effective_price(promotions))
    hits = (
        select(ProductModel.id)
        .join(CategoryModel, CategoryModel.id == ProductModel.category_id)
        .where(listed_predicate(), *conditions)
    )
    return select(func.count()).select_from(hits.limit(MIN_FULL_TEXT_HITS).subquery())


def excludes_words_statement(term: str) -> Select[str]:
    return select(cast(_tsquery(term), Text))


def tsquery_negates(tsquery_text: str) -> bool:
    """PostgreSQL's own parse decides what `-word` means (`lamp - moon` negates too)."""
    return "!" in _LEXEME.sub("", tsquery_text)


def suggestions_statement(term: str, limit: int) -> Select[UUID, str, str, ProductType]:
    stmt = (
        select(ProductModel.id, ProductModel.name, ProductModel.slug, ProductModel.type)
        .join(CategoryModel, CategoryModel.id == ProductModel.category_id)
        .where(listed_predicate(), _fuzzy(term))
    )
    score = func.word_similarity(_term(term), ProductModel.name)
    return stmt.order_by(score.desc(), ProductModel.name, ProductModel.id).limit(limit)


def trigram_threshold_statement() -> Select[str]:
    """Transaction-local, so it never leaks to another request on a pooled connection."""
    setting = "pg_trgm.word_similarity_threshold"
    return select(func.set_config(setting, str(WORD_SIMILARITY_THRESHOLD), True))


class StorefrontProductQuery:
    """Read-only: the storefront never writes, so it takes no locks. `promotions` are the
    active ones the caller prices with; price filters and sorts use the same price."""

    def __init__(self, session: AsyncSession, promotions: Sequence[Promotion] = ()) -> None:
        self._session = session
        self._promotions = tuple(promotions)

    async def full_text_hits(self, filters: StorefrontFilter) -> int:
        stmt = full_text_hits_statement(filters, self._promotions)
        return int((await self._session.execute(stmt)).scalar_one())

    async def excludes_words(self, term: str) -> bool:
        return tsquery_negates(
            (await self._session.execute(excludes_words_statement(term))).scalar_one()
        )

    async def list_page(
        self,
        *,
        limit: int,
        sort: StorefrontSort,
        filters: StorefrontFilter,
        mode: SearchMode = SearchMode.FULL_TEXT,
        after: tuple[CursorKey, UUID] | None = None,
    ) -> list[tuple[StorefrontProduct, CursorKey]]:
        if filters.q is not None and mode is SearchMode.FUZZY:
            await self._session.execute(trigram_threshold_statement())
        stmt = page_statement(
            limit=limit,
            sort=sort,
            filters=filters,
            mode=mode,
            after=after,
            promotions=self._promotions,
        )
        rows = (await self._session.execute(stmt)).all()
        return [(_to_storefront((p, c, m, k)), key) for p, c, m, k, key in rows]

    async def suggestions(self, term: str, limit: int) -> list[SearchSuggestion]:
        await self._session.execute(trigram_threshold_statement())
        rows = (await self._session.execute(suggestions_statement(term, limit))).all()
        return [SearchSuggestion(r.id, r.name, r.slug, r.type) for r in rows]

    async def get_by_slug(self, slug: str) -> StorefrontProduct | None:
        stmt = _base().where(ProductModel.slug == slug)
        row = (await self._session.execute(stmt)).one_or_none()
        if row is None:
            return None
        product, category, material, colour = row
        return _to_storefront((product, category, material, colour))
