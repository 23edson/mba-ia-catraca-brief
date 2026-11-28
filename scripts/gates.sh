#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-catraca}"
export DB_PORT="${DB_PORT:-54329}"

STARTED_POSTGRES=0
cleanup() {
  if [[ "$STARTED_POSTGRES" -eq 1 ]]; then
    docker compose -p "$COMPOSE_PROJECT_NAME" down >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if ! docker compose -p "$COMPOSE_PROJECT_NAME" ps --status running --services 2>/dev/null | grep -qx postgres; then
  docker compose -p "$COMPOSE_PROJECT_NAME" up -d --wait postgres
  STARTED_POSTGRES=1
fi

# Ensure isolated catraca_test DB exists so tests never pollute product DB catraca
DB_EXISTS="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
  psql -U "${POSTGRES_USER:-catraca}" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'catraca_test'")"
if [[ "$DB_EXISTS" != "1" ]]; then
  docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "${POSTGRES_USER:-catraca}" -d postgres -c "CREATE DATABASE catraca_test;" >/dev/null
fi

TEST_DB_URL="postgres://${POSTGRES_USER:-catraca}:${POSTGRES_PASSWORD:-catraca}@127.0.0.1:${DB_PORT}/catraca_test"

npm run typecheck
npm run lint
DATABASE_URL="$TEST_DB_URL" DB_PORT="$DB_PORT" GATEWAY_FAST_MS="${GATEWAY_FAST_MS:-50}" npm test
node "$ROOT_DIR/scripts/check-guards.mjs" --root "$ROOT_DIR" --check all
