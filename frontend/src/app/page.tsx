import { HeroSection } from "@/components/home/HeroSection";
import { FeaturedProductsSection } from "@/components/home/FeaturedProductsSection";
import { HomePromotionBanner } from "@/components/home/HomePromotionBanner";
import { CategoryShowcaseSection } from "@/components/home/CategoryShowcaseSection";
import { WhyChooseSection } from "@/components/home/WhyChooseSection";
import { CustomRequestCtaSection } from "@/components/home/CustomRequestCtaSection";
import { QueryClient, HydrationBoundary, dehydrate } from "@tanstack/react-query";
import { FEATURED_PRODUCTS_PARAMS } from "@/components/home/featuredProducts";
import { seedProductList, seedReferenceData } from "@/lib/catalog/serverCatalog";

// REAL STOREFRONT INTEGRATION — PHASE 1: the real Bekaa3D home surface.
// Featured products and categories come from the real backend (FVS-013's
// own ProductGrid/ProductCard, FVS-010's own category list) — if either
// fetch returns nothing, that section omits itself rather than showing a
// placeholder. Why Choose Bekaa3D is static, honest brand copy (no
// invented stats/testimonials). Still a server component at the root:
// the data-fetching pieces are client components nested inside it.
//
// Batch 3 — Stitch home (PAGE-SPECS S1) in its section order, full-width
// bands with alternating surfaces and the 96px (64px mobile) rhythm:
// split hero → category bento → featured products → feature tiles → CTA
// panel. Stitch's STL strip and testimonials have no real data and are not
// built (redesign plan, Batch 3 deviations). The promo banner now sits after
// the products, as in Stitch, but only while the backend reports an active
// promotion — it is driven entirely by GET /api/v1/promotions.
// Featured products and categories are fetched on the server too, so the HTML
// holds them (serverCatalog.ts); the client components take over from there.
export const dynamic = "force-dynamic";

export default async function Home() {
  const queryClient = new QueryClient();
  await Promise.all([seedProductList(queryClient, FEATURED_PRODUCTS_PARAMS), seedReferenceData(queryClient, "categories")]);
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <HeroSection
        supportingCopy="Ready-made physical prints in a choice of material and color, and downloadable digital design files for anyone running their own printer."
        primaryCta={{ label: "Shop Now", href: "/shop" }}
        secondaryCta={{ label: "Learn More", href: "/about" }}
      />
      <CategoryShowcaseSection />
      <FeaturedProductsSection />
      <HomePromotionBanner />
      <WhyChooseSection />
      <CustomRequestCtaSection />
    </HydrationBoundary>
  );
}
