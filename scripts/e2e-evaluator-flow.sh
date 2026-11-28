#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-catraca}"
export PORT="${PORT:-3000}"
export BASE_URL="${BASE_URL:-http://127.0.0.1:${PORT}}"

STEPS_DIR="$ROOT_DIR/scripts/e2e/steps"
if [[ ! -d "$STEPS_DIR" ]]; then
  echo "Error: E2E steps directory not found: $STEPS_DIR" >&2
  exit 1
fi

mapfile -t STEPS < <(LC_ALL=C find "$STEPS_DIR" -maxdepth 1 -type f -name '[0-9][0-9]-*.sh' | LC_ALL=C sort)

if [[ "${#STEPS[@]}" -eq 0 ]]; then
  echo "Error: no E2E step scripts found in $STEPS_DIR" >&2
  exit 1
fi

for step in "${STEPS[@]}"; do
  echo "==> Running E2E step: $(basename "$step")"
  bash "$step"
done

echo "All ${#STEPS[@]} E2E step(s) passed against ${BASE_URL}"
