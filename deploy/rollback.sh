#!/usr/bin/env bash
# Return api, worker and frontend to an earlier image (docs/plans/DEPLOY-production-plan.md §10.2).
#
#   deploy/rollback.sh          # the release before the last update (.prev-tag)
#   deploy/rollback.sh <tag>    # any image tag still on the server (docker images bekaa3d-backend)
#
# Code only: the database stays as it is. If the failed release ran a migration the old
# code cannot use, restore the predeploy dump instead (plan §9, "Real restore").
set -Eeuo pipefail
cd "$(dirname "$0")/.."

dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

set -a
# shellcheck source=/dev/null
. ./.env.production
set +a
current=$APP_TAG

tag=${1:-}
if [ -z "$tag" ]; then
	[ -f .prev-tag ] || {
		echo "rollback: no .prev-tag; pass a tag" >&2
		exit 2
	}
	tag=$(cat .prev-tag)
fi

for repo in bekaa3d-backend bekaa3d-frontend; do
	docker image inspect "$repo:$tag" >/dev/null 2>&1 || {
		echo "rollback: image $repo:$tag is not on this server" >&2
		exit 1
	}
done

echo "rollback: $current -> $tag"
sed -i "s/^APP_TAG=.*/APP_TAG=$tag/" .env.production
# Rolling back again returns to the release we are leaving.
echo "$current" >.prev-tag
dc up -d --no-build api worker frontend

ready=$(curl -fsS --retry 20 --retry-delay 3 --retry-all-errors "https://$SITE_DOMAIN/api/health/ready" || true)
if [[ $ready != *"\"$tag\""* ]]; then
	echo "rollback: /api/health/ready does not report $tag; check 'dc ps' and 'dc logs api'." >&2
	exit 1
fi
echo "rollback: $tag is live"
