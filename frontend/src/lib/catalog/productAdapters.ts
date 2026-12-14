import type {
  Capabilities,
  CategorySummary,
  DimensionsRead,
  DiscountType,
  FacetSummary,
  ProductDetail,
  ProductListItem,
  ProductType,
  PublicImage,
  PurchaseMode,
} from "./productTypes";
import { safeVideoEmbedUrl } from "./productVideo";

// #ARCHITECTURE-PRODUCT-DISPLAY-MODEL
//
// UI-facing, camelCase models — the only shape ProductCard/ProductGrid/the
// product detail page ever see. Adapters below are the single place that
// converts the confirmed wire contract (productTypes.ts) into this shape;
// no component imports productTypes directly or re-implements this mapping
// (bekaa3d-api-contract: adapt in one place, never duplicate).
//
// Every null in the wire contract is preserved as null here — never
// defaulted to a placeholder string/zero/false, since (per B2/B3) null is a
// meaningful "this does not apply to this product type" signal, not missing
// data.
export interface ProductCardImage {
  src: string;
  alt: string;
}

export interface ProductPromotionModel {
  id: string;
  name: string;
  badgeText: string | null;
  discountType: DiscountType;
  discountValue: number;
  endsAt: string;
  // The server's own list price (`list_price`), shown struck through.
  listPrice: { amountCents: number; currency: string };
}

export interface ProductCardModel {
  id: string;
  type: ProductType;
  name: string;
  slug: string;
  coverImage: ProductCardImage | null;
  // The server's current price (the promotional one while `promotion` is set).
  price: { amountCents: number; currency: string };
  promotion: ProductPromotionModel | null;
  category: CategorySummary;
  material: FacetSummary | null;
  colour: FacetSummary | null;
  isAvailable: boolean;
  purchaseMode: PurchaseMode | null;
  averageRating: number;
  reviewCount: number;
  isFeatured: boolean;
}

export interface ProductGalleryImageModel {
  id: string;
  src: string;
  alt: string;
}

export interface ProductDimensionsModel {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
}

export interface ProductCapabilitiesModel {
  canAddToCart: boolean;
  canOffer: boolean;
  whatsappAvailable: boolean;
}

export interface ProductDetailModel extends ProductCardModel {
  description: string | null;
  images: readonly ProductGalleryImageModel[];
  videoEmbedUrl: string | null;
  dimensions: ProductDimensionsModel | null;
  productionLeadTimeDays: number | null;
  batchSize: number | null;
  maxQuantityPerLine: number | null;
  capabilities: ProductCapabilitiesModel;
}

function toCoverImage(image: PublicImage | null, fallbackAlt: string): ProductCardImage | null {
  if (!image) {
    return null;
  }
  return { src: image.url, alt: image.alt_text ?? fallbackAlt };
}

function toDimensions(dimensions: DimensionsRead | null): ProductDimensionsModel | null {
  if (!dimensions) {
    return null;
  }
  return { lengthMm: dimensions.length_mm, widthMm: dimensions.width_mm, heightMm: dimensions.height_mm };
}

function toCapabilities(capabilities: Capabilities): ProductCapabilitiesModel {
  return {
    canAddToCart: capabilities.can_add_to_cart,
    canOffer: capabilities.can_offer,
    whatsappAvailable: capabilities.whatsapp_available,
  };
}

export function toProductCardModel(item: ProductListItem): ProductCardModel {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    slug: item.slug,
    coverImage: toCoverImage(item.cover_image, item.name),
    price: { amountCents: item.price.amount_cents, currency: item.price.currency },
    // `list_price` is only read alongside a promotion (the server always sends
    // both); nothing here derives one price from another.
    promotion: item.promotion
      ? {
          id: item.promotion.id,
          name: item.promotion.name,
          badgeText: item.promotion.badge_text,
          discountType: item.promotion.discount_type,
          discountValue: item.promotion.discount_value,
          endsAt: item.promotion.ends_at,
          listPrice: { amountCents: item.list_price.amount_cents, currency: item.list_price.currency },
        }
      : null,
    category: item.category,
    material: item.material,
    colour: item.colour,
    isAvailable: item.is_available,
    purchaseMode: item.purchase_mode,
    averageRating: item.average_rating,
    reviewCount: item.review_count,
    isFeatured: item.is_featured,
  };
}

export function toProductDetailModel(detail: ProductDetail): ProductDetailModel {
  return {
    ...toProductCardModel(detail),
    description: detail.description,
    images: detail.images.map((image) => ({
      id: image.id,
      src: image.url,
      alt: image.alt_text ?? detail.name,
    })),
    videoEmbedUrl: safeVideoEmbedUrl(detail.video?.embed_url),
    dimensions: toDimensions(detail.dimensions),
    productionLeadTimeDays: detail.production_lead_time_days,
    batchSize: detail.batch_size,
    maxQuantityPerLine: detail.max_quantity_per_line,
    capabilities: toCapabilities(detail.capabilities),
  };
}
