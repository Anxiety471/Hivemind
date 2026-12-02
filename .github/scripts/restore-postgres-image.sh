#!/usr/bin/env bash
set -euo pipefail

PREFIX="${TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX:-}"
IMAGE="${PREFIX}library/postgres:18-alpine"
CACHE_DIR="${RUNNER_TEMP:-/tmp}/docker-postgres-cache"
CACHE_TAR="$CACHE_DIR/postgres-18-alpine.tar"
mkdir -p "$CACHE_DIR"

if [[ -f "$CACHE_TAR" ]]; then
  docker load -i "$CACHE_TAR"
else
  docker pull "$IMAGE"
  docker save -o "$CACHE_TAR" "$IMAGE"
fi

# The cache key carries the registry prefix, so a hit should already hold this job's tag. A tarball
# saved under the old week-only key can still arrive; then find the loaded postgres tag and align it
# with this job's names instead of failing on a tag that no layer has.
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  loaded=""
  if listing="$(docker image ls --format '{{.Repository}}:{{.Tag}}')"; then
    loaded="$(printf '%s\n' "$listing" | grep -E '(^|/)library/postgres:18-alpine$' | head -n1 || true)"
  else
    echo "::warning::docker image ls failed; pulling $IMAGE instead of retagging a cached load."
  fi
  if [[ -n "$loaded" ]]; then
    docker tag "$loaded" "$IMAGE"
  else
    docker pull "$IMAGE"
  fi
fi

# Testcontainers prefixes postgres without the library/ namespace used by docker run.
docker tag "$IMAGE" "${PREFIX}postgres:18-alpine"
