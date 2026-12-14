# ADR-059: A product may carry one YouTube or Vimeo video link, embedded through the privacy players; no video uploads

**Status:** Accepted (2026-12-12).
**Date:** 2026-12-12
**Source basis:** Owner decision of 2026-12-12: physical and digital products may show an optional video, given as a YouTube or Vimeo link, never as an uploaded file. The SRS has no video requirement; this ADR adds one.

## Context

Product pages show only images. The owner wants to show a short video on some products (a print in motion, a model turned around). Hosting video ourselves would mean large uploads, transcoding, storage and bandwidth on a free server, plus malware scanning of a new file type. YouTube and Vimeo already host and stream video well, so a link is enough.

Embedding third-party players has two costs: the page must allow those frames in its Content-Security-Policy, and a plain YouTube embed sets tracking cookies as soon as the page loads.

## Decision

1. **One optional `products.video_url` (TEXT, nullable)** on either product type. It is editable through the existing admin create and PATCH (`video_url`; null clears it) and is audited with the rest of the product's state. Not a physical-only field.
2. **An allowlist, checked at the edge and the domain.** Accepted: `https` links to `youtube.com` / `www.` / `m.` (`/watch?v=`, `/shorts/`, `/embed/`, `/live/`), `youtu.be`, `www.youtube-nocookie.com/embed/`, `vimeo.com` / `www.vimeo.com` (`/<id>` or `/<id>/<hash>` for unlisted videos) and `player.vimeo.com/video/<id>`. A YouTube id is 11 characters of `[A-Za-z0-9_-]`; a Vimeo id is digits. No other host, scheme, port or credentials. Anything else is `422 VALIDATION_ERROR` on `video_url`.
3. **Stored canonical**: `https://www.youtube.com/watch?v=<id>` or `https://vimeo.com/<id>[/<hash>]`. The API canonicalises; the domain refuses a non-canonical value; `ck_products_video_url_format` refuses one at the database.
4. **The storefront never sends the stored link.** `ProductDetail.video` is `{provider, embed_url}` or null, where `embed_url` is built server-side on `https://www.youtube-nocookie.com/embed/<id>` or `https://player.vimeo.com/video/<id>?…dnt=1`.
5. **The product page embeds it lazily**: a sandboxed `<iframe loading="lazy">` with a title and `referrerpolicy="strict-origin-when-cross-origin"`, and the frontend renders it only if `embed_url` starts with one of those two origins.
6. **CSP `frame-src`** adds exactly `https://www.youtube-nocookie.com` and `https://player.vimeo.com` next to Turnstile. `script-src`, `connect-src` and `img-src` do not change: the players run inside their own frames.

## Consequences

+ No upload, storage, transcoding or scanning work, and no bandwidth cost for video.
+ A visitor who never scrolls to the video loads nothing from YouTube or Vimeo, and the no-cookie and `dnt=1` players do not set tracking cookies before playback.
- The video depends on a third party: if the owner deletes or makes it private there, the page shows the provider's "unavailable" frame. The admin must keep the link working.
- Supporting another provider needs a new ADR, a domain change, a migration of the CHECK and a CSP change.
