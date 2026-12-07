#!/usr/bin/env bash
# Database dump + uploads archive (docs/plans/DEPLOY-production-plan.md §9).
#
#   deploy/backup.sh nightly     # host cron 02:30; keeps 7 locally, copies off-server
#   deploy/backup.sh predeploy   # called by deploy/update.sh; keeps 3, local only
#
# The off-server copy goes to the rclone remote `offsite`: a `crypt` remote over
# Cloudflare R2 or Backblaze B2 (same setup either way, plan §9), so everything leaves
# the server encrypted. Failures ping HC_URL/fail when HC_URL is set.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

set -a
# shellcheck source=/dev/null
. ./.env.production
set +a

kind=${1:-nightly}
case "$kind" in
nightly) keep=7 ;;
predeploy) keep=3 ;;
*)
	echo "usage: $0 [nightly|predeploy]" >&2
	exit 2
	;;
esac

ping_hc() {
	if [ -n "${HC_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$HC_URL$1" >/dev/null || true; fi
}
trap 'echo "backup: FAILED at line $LINENO" >&2; ping_hc /fail' ERR

dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
if [ "$used" -ge 85 ]; then
	echo "backup: disk is ${used}% full" >&2
	false
fi

stamp=$(date +%F-%H%M)
mkdir -p backups
db="backups/$kind-db-$stamp.dump"
files="backups/$kind-files-$stamp.tgz"

dc exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc >"$db.tmp"
mv "$db.tmp" "$db"
# Root inside a throwaway container reads every file; the redirect writes the archive
# as the calling user.
docker run --rm -v bekaa3d_appdata:/d:ro alpine:3 tar czf - -C /d . >"$files.tmp"
mv "$files.tmp" "$files"
echo "backup: wrote $db ($(du -h "$db" | cut -f1)) and $files ($(du -h "$files" | cut -f1))"

for pattern in "$kind-db-*.dump" "$kind-files-*.tgz"; do
	find backups -maxdepth 1 -name "$pattern" -printf '%T@ %p\n' | sort -rn | tail -n +$((keep + 1)) |
		cut -d' ' -f2- | xargs -r rm --
done

if [ "$kind" = nightly ]; then
	rclone copy "$db" offsite:db/
	rclone copy "$files" offsite:files/
	# The restore needs PHONE_HASH_SALT and MFA_SECRET_KEY; the crypt remote encrypts it.
	rclone copy .env.production offsite:config/
	rclone delete --min-age 30d offsite:db/
	rclone delete --min-age 30d offsite:files/
	echo "backup: copied off-server"
	ping_hc ""
fi
