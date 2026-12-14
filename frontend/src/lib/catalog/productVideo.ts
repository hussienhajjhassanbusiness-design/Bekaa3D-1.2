import { VIDEO_EMBED_ORIGINS } from "@/lib/config/securityHeaders";

// ADR-059. The server builds `embed_url`; this re-check keeps the page from
// framing anything but the two privacy players even if the payload changes.
export function safeVideoEmbedUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return (VIDEO_EMBED_ORIGINS as readonly string[]).includes(url.origin) && url.username === "" ? url.href : null;
  } catch {
    return null;
  }
}

const ADMIN_VIDEO_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
  "vimeo.com",
  "www.vimeo.com",
  "player.vimeo.com",
]);

// Fast form feedback only: the server's allowlist (ADR-059) is the real check.
export function isAllowedVideoLink(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" && ADMIN_VIDEO_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
