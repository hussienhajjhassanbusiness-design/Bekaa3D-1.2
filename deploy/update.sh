#!/usr/bin/env bash
# Update production to the tip of the deploy branch (docs/plans/DEPLOY-production-plan.md §10.2).
#
#   deploy/update.sh
#
# Order: fetch -> build (old containers keep serving) -> pre-deploy backup -> migrate ->
# swap containers -> health check. A failure before the swap leaves the running release
# untouched; APP_TAG in .env.production changes only once the migration has succeeded.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

branch=${DEPLOY_BRANCH:-deploy/production}
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

set -a
# shellcheck source=/dev/null
. ./.env.production
set +a
prev=$APP_TAG

git fetch origin
git merge --ff-only "origin/$branch"
tag=$(git rev-parse --short HEAD)
echo "update: $prev -> $tag"

deploy/update-cloudflare-ips.sh

# The shell value wins over the env file, so the build and the migration use the new tag
# while the file (and any manual `dc` command) still names the running one.
export APP_TAG=$tag
dc build
deploy/backup.sh predeploy
dc run --rm api alembic upgrade head

sed -i "s/^APP_TAG=.*/APP_TAG=$tag/" .env.production
echo "$prev" >.prev-tag
dc up -d
dc exec caddy caddy reload --config /etc/caddy/Caddyfile

ready=$(curl -fsS --retry 20 --retry-delay 3 --retry-all-errors "https://$SITE_DOMAIN/api/health/ready" || true)
if [[ $ready != *"\"$tag\""* ]]; then
	echo "update: /api/health/ready does not report $tag; check 'dc ps' and 'dc logs api'." >&2
	echo "update: roll back with deploy/rollback.sh $prev" >&2
	exit 1
fi
echo "update: $tag is live"
if [[ $ready == *'"email":"misconfigured"'* ]]; then
	echo "update: WARNING the site is up but its email is misconfigured (no mail is leaving)." >&2
	echo "update: check EMAIL_* in .env.production; the reason is in 'dc logs api | grep email_misconfigured'." >&2
fi

# Keep the three newest images of each, and never the running or the previous one.
for repo in bekaa3d-backend bekaa3d-frontend; do
	docker images "$repo" --format '{{.Tag}}' | tail -n +4 | while read -r old; do
		if [ "$old" != "$tag" ] && [ "$old" != "$prev" ]; then docker rmi "$repo:$old" >/dev/null || true; fi
	done
done
