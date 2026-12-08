#!/usr/bin/env bash
# Deploy on the server: the one entry point, run from anywhere in the checkout.
#
#   scripts/deploy.sh
#
# Runs deploy/update.sh, which stops on the first error (set -Eeuo pipefail):
# git pull (fast-forward of the deploy branch) -> build -> pre-deploy backup ->
# alembic upgrade head -> up -d -> health check that /api/health/ready reports the new commit.
# It is the same script, not a copy, so the two can never drift apart.
set -Eeuo pipefail
exec "$(dirname "$0")/../deploy/update.sh" "$@"
