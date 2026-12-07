#!/usr/bin/env bash
# Writes deploy/cloudflare-ips.caddy: Caddy's `trusted_proxies` line built from Cloudflare's
# published ranges (docs/plans/DEPLOY-production-plan.md §3). Run before the first start and
# on every update (deploy/update.sh does). Keeps the previous file if a download fails.
set -euo pipefail
cd "$(dirname "$0")"

v4=$(curl -fsS --max-time 15 https://www.cloudflare.com/ips-v4)
v6=$(curl -fsS --max-time 15 https://www.cloudflare.com/ips-v6)
ranges=$(printf '%s\n%s\n' "$v4" "$v6" | tr -s '[:space:]' ' ' | sed 's/^ //; s/ $//')

# A sanity floor: Cloudflare publishes well over ten ranges. Anything less is a bad answer.
count=$(wc -w <<<"$ranges")
if [ "$count" -lt 10 ]; then
	echo "update-cloudflare-ips: only $count ranges received; keeping the existing file" >&2
	exit 1
fi

printf 'trusted_proxies static %s\n' "$ranges" > cloudflare-ips.caddy.tmp
mv cloudflare-ips.caddy.tmp cloudflare-ips.caddy
echo "update-cloudflare-ips: wrote $count ranges"
