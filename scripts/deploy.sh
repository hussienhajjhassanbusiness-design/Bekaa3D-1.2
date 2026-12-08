#!/usr/bin/env bash
# Deploy on the server: runs deploy/update.sh (its header lists the steps; it stops on any error).
set -Eeuo pipefail
exec "$(dirname "$0")/../deploy/update.sh" "$@"
