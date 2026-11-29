#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
DEMO_PASS="${DEMO_PASS:-catraca123}"
PARTNER_KEY="${PARTNER_KEY:-demo-catraca-partner-key}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# status <label> <expected> [curl args...]  -> body in $TMP_DIR/body
status() {
  local label="$1" expected="$2"
  shift 2
  local actual
  actual="$(curl -sS -o "$TMP_DIR/body" -w "%{http_code}" "$@")"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL [${label}]: expected HTTP ${expected}, got HTTP ${actual}. Body: $(cat "$TMP_DIR/body")" >&2
    exit 1
  fi
}

login() {
  status "login $1" 200 -c "$TMP_DIR/$1.jar" -X POST "${BASE_URL}/api/auth/login" \
    -H "Content-Type: application/json" -d "{\"email\":\"$1@demo.catraca\",\"password\":\"${DEMO_PASS}\"}"
}
login orga
login orgb
login participante

STARTS="$(date -u -d '+7 days' +%Y-%m-%dT%H:%M:%S.000Z)"
NAME="E2E Evento $(date +%s)-$$"
status "create event" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"${NAME}\",\"startsAt\":\"${STARTS}\",\"location\":\"Bar do Zé\",\"capacity\":50,\"priceCents\":4990}"
EVENT_ID="$(grep -o '"id":"evt_[0-9a-f]*"' "$TMP_DIR/body" | head -1 | cut -d'"' -f4)"
grep -q '"status":"draft"' "$TMP_DIR/body" || { echo "FAIL [draft status]" >&2; exit 1; }

# Draft is hidden; published is visible.
status "storefront draft" 200 "${BASE_URL}/api/events"
if grep -q "$EVENT_ID" "$TMP_DIR/body"; then echo "FAIL [draft leaked on storefront]" >&2; exit 1; fi
status "publish" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${EVENT_ID}/publish"
status "storefront published" 200 "${BASE_URL}/api/events"
grep -q "$EVENT_ID" "$TMP_DIR/body" || { echo "FAIL [published missing from storefront]" >&2; exit 1; }

# Price edit persists.
status "edit price" 200 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${EVENT_ID}" \
  -H "Content-Type: application/json" -d '{"priceCents":5990}'
status "read after edit" 200 -b "$TMP_DIR/orga.jar" "${BASE_URL}/api/organizer/events/${EVENT_ID}"
grep -q '"priceCents":5990' "$TMP_DIR/body" || { echo "FAIL [price not persisted]" >&2; exit 1; }

# R13: foreign organizer gets 404 without event data; other roles are rejected.
status "organizer B foreign get" 404 -b "$TMP_DIR/orgb.jar" "${BASE_URL}/api/organizer/events/${EVENT_ID}"
if grep -q "$NAME" "$TMP_DIR/body"; then echo "FAIL [404 leaked event data]" >&2; exit 1; fi
status "visitor" 401 "${BASE_URL}/api/organizer/events/${EVENT_ID}"
status "partner key" 401 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/organizer/events/${EVENT_ID}"
status "participant" 403 -b "$TMP_DIR/participante.jar" "${BASE_URL}/api/organizer/events/${EVENT_ID}"

echo "PASS: 20-events (${BASE_URL})"
