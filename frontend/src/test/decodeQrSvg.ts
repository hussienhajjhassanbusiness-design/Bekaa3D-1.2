import jsQR from "jsqr";

const SCALE = 4;

// Rasterises the QrCode SVG's module path and decodes it like a phone camera would.
export function decodeQrSvg(svg: SVGSVGElement): string | null {
  const size = Number(svg.getAttribute("viewBox")?.split(" ")[2]);
  const d = svg.querySelector("path")?.getAttribute("d") ?? "";
  const px = size * SCALE;
  const rgba = new Uint8ClampedArray(px * px * 4).fill(255);
  for (const [, x, y] of d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < SCALE; dy++) {
      for (let dx = 0; dx < SCALE; dx++) {
        const i = ((Number(y) * SCALE + dy) * px + Number(x) * SCALE + dx) * 4;
        rgba.fill(0, i, i + 3);
      }
    }
  }
  return jsQR(rgba, px, px)?.data ?? null;
}
