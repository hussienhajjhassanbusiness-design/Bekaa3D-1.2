import { safeVideoEmbedUrl } from "@/lib/catalog/productVideo";

export interface ProductVideoProps {
  embedUrl: string | null;
  productName: string;
}

// ADR-059: a lazy iframe on a privacy player only, so nothing loads from
// YouTube or Vimeo until the visitor scrolls near it.
export function ProductVideo({ embedUrl, productName }: ProductVideoProps) {
  const src = safeVideoEmbedUrl(embedUrl);
  if (!src) return null;
  return (
    <section aria-labelledby="product-video-heading" className="mt-8">
      <h2 id="product-video-heading" className="mb-4 font-headline text-headline-md text-on-surface">
        Video
      </h2>
      <div className="relative aspect-video w-full overflow-hidden rounded-card bg-surface-container">
        <iframe
          src={src}
          title={`${productName} video`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
          className="absolute inset-0 h-full w-full border-0"
        />
      </div>
    </section>
  );
}
