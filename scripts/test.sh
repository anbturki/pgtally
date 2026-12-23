#!/bin/sh
# Runs the end-to-end tests against a throwaway Postgres, removed afterwards.
set -eu
cd "$(dirname "$0")/.."

POSTGRES_IMAGE="${TEST_POSTGRES_IMAGE:-postgres:18-alpine}"
export TEST_POSTGRES_PORT="${TEST_POSTGRES_PORT:-3437}"
POSTGRES="pgtally-test-postgres-$$"

trap 'docker rm -f "$POSTGRES" >/dev/null 2>&1' EXIT INT TERM
docker run -d --name "$POSTGRES" -p "127.0.0.1:$TEST_POSTGRES_PORT:5432" \
  --tmpfs /var/lib/postgresql \
  -e PGDATA=/var/lib/postgresql/test \
  -e POSTGRES_PASSWORD=test-only \
  "$POSTGRES_IMAGE" >/dev/null

tries=0
until docker exec "$POSTGRES" pg_isready -q -h 127.0.0.1 -U postgres; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { docker logs "$POSTGRES"; exit 1; }
  sleep 1
done

bun test server/test "$@"
