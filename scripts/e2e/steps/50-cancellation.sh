#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:${PORT:-3000}}"
DEMO_PASS="${DEMO_PASS:-catraca123}"
PARTNER_KEY="${PARTNER_KEY:-demo-catraca-partner-key}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-catraca}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

now_ms() {
  node -e 'process.stdout.write(String(Date.now()))'
}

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

json_field() {
  node -e '
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const keys = process.argv[2].split(".");
    let cur = data;
    for (const k of keys) cur = cur?.[k];
    if (cur === undefined || cur === null) process.exit(1);
    process.stdout.write(String(cur));
  ' "$1" "$2"
}

event_in_storefront() {
  local event_id="$1"
  status "list events" 200 "${BASE_URL}/api/events"
  node -e '
    const fs = require("node:fs");
    const { events } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(events.some((e) => e.id === process.argv[2]) ? "yes" : "no");
  ' "$TMP_DIR/body" "$event_id"
}

ticket_status() {
  local cookie_jar="$1" ticket_id="$2"
  status "my tickets" 200 -b "$cookie_jar" "${BASE_URL}/api/me/tickets"
  node -e '
    const fs = require("node:fs");
    const { tickets } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const t = tickets.find((x) => x.ticketId === process.argv[2]);
    if (!t) process.exit(1);
    process.stdout.write(String(t.status));
  ' "$TMP_DIR/body" "$ticket_id"
}

wait_ticket_status() {
  local cookie_jar="$1" ticket_id="$2" expected="$3" max_secs="$4"
  local start_ms cur_ms elapsed_ms st
  start_ms="$(now_ms)"
  while true; do
    st="$(ticket_status "$cookie_jar" "$ticket_id")"
    cur_ms="$(now_ms)"
    elapsed_ms="$((cur_ms - start_ms))"
    if [[ "$st" == "$expected" ]]; then
      echo "$elapsed_ms"
      return 0
    fi
    if (( elapsed_ms > max_secs * 1000 )); then
      echo "FAIL [ticket ${ticket_id}]: expected ${expected} within ${max_secs}s, still ${st}" >&2
      exit 1
    fi
    sleep 0.25
  done
}

login() {
  local handle="$1" email="$2"
  status "login ${handle}" 200 -c "$TMP_DIR/${handle}.jar" -X POST "${BASE_URL}/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"email\":\"${email}\",\"password\":\"${DEMO_PASS}\"}"
}

login orga "orga@demo.catraca"
login orgb "orgb@demo.catraca"
login part "participante@demo.catraca"

STARTS="$(node -e 'process.stdout.write(new Date(Date.now() + 10 * 86400e3).toISOString())')"
RUN_TAG="$(date +%s)-$$"

# 1. Cancelling a draft event returns 409 event_not_published (AC-F05-1).
status "create draft" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Draft F05 ${RUN_TAG}\",\"startsAt\":\"${STARTS}\",\"location\":\"Bar F05\",\"capacity\":5,\"priceCents\":5000}"
E_DRAFT="$(json_field "$TMP_DIR/body" id)"

status "cancel draft" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E_DRAFT}/cancel"
[[ "$(json_field "$TMP_DIR/body" error)" == "event_not_published" ]] || { echo "FAIL [draft error code]" >&2; exit 1; }

# 2. Create & publish target event as Organizador A; verify R13 isolation & RBAC (AC-F05-1, AC-INT-07).
EVENT_NAME="Show Cancelamento F05 ${RUN_TAG}"
status "create published candidate" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"${EVENT_NAME}\",\"startsAt\":\"${STARTS}\",\"location\":\"Bar F05\",\"capacity\":5,\"priceCents\":5000}"
E_CANCEL="$(json_field "$TMP_DIR/body" id)"
status "publish target" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/publish"
[[ "$(event_in_storefront "$E_CANCEL")" == "yes" ]] || { echo "FAIL [published event missing from storefront]" >&2; exit 1; }

status "foreign organizer cancel" 404 -b "$TMP_DIR/orgb.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"
[[ "$(json_field "$TMP_DIR/body" error)" == "event_not_found" ]] || { echo "FAIL [foreign 404 code]" >&2; exit 1; }
if grep -q "$EVENT_NAME" "$TMP_DIR/body"; then
  echo "FAIL [foreign 404 leaked event name]" >&2
  exit 1
fi
status "visitor cancel" 401 -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"
status "partner key cancel" 401 -H "X-Api-Key: ${PARTNER_KEY}" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"
status "participant cancel" 403 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"

# 3. Buy fast 0001 ticket (confirm <= 5s) and slow 0003 ticket (stays pending 30-40s).
status "buy 0001" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_CANCEL}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T_CONF="$(json_field "$TMP_DIR/body" ticketId)"
CONF_MS="$(wait_ticket_status "$TMP_DIR/part.jar" "$T_CONF" confirmed 5)"
echo "  0001 confirmed in ${CONF_MS}ms"

T_SLOW_START_MS="$(now_ms)"
status "buy 0003" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_CANCEL}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000003"}'
T_SLOW="$(json_field "$TMP_DIR/body" ticketId)"
[[ "$(ticket_status "$TMP_DIR/part.jar" "$T_SLOW")" == "pending" ]] || { echo "FAIL [T_SLOW initial pending]" >&2; exit 1; }

# 4. Cancel event well before 30s; assert <= 10s transitions and post-cancellation invariants (AC-F05-2, AC-F05-3).
PRE_CANCEL_ELAPSED="$(( $(now_ms) - T_SLOW_START_MS ))"
if (( PRE_CANCEL_ELAPSED >= 25000 )); then
  echo "FAIL [pre-cancel window]: took ${PRE_CANCEL_ELAPSED}ms before cancelling" >&2
  exit 1
fi

CANCEL_START_MS="$(now_ms)"
status "cancel event" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"
[[ "$(json_field "$TMP_DIR/body" status)" == "cancelled" ]] || { echo "FAIL [cancel status]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" availableSeats)" == "0" ]] || { echo "FAIL [cancel availableSeats != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" refundedTickets)" == "1" ]] || { echo "FAIL [cancel refundedTickets != 1]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" cancelledTickets)" == "1" ]] || { echo "FAIL [cancel cancelledTickets != 1]" >&2; exit 1; }
[[ -n "$(json_field "$TMP_DIR/body" cancelledAt)" ]] || { echo "FAIL [cancel cancelledAt empty]" >&2; exit 1; }

REFUND_MS="$(wait_ticket_status "$TMP_DIR/part.jar" "$T_CONF" refunded 10)"
CANCEL_TKT_ST="$(ticket_status "$TMP_DIR/part.jar" "$T_SLOW")"
TRANSITION_MS="$(( $(now_ms) - CANCEL_START_MS ))"
if [[ "$CANCEL_TKT_ST" != "cancelled" ]] || (( TRANSITION_MS > 10000 )); then
  echo "FAIL [transition SLA]: T_SLOW=${CANCEL_TKT_ST}, elapsed=${TRANSITION_MS}ms (refund=${REFUND_MS}ms)" >&2
  exit 1
fi
echo "  confirmed->refunded & pending->cancelled verified in ${TRANSITION_MS}ms (<= 10s)"

[[ "$(event_in_storefront "$E_CANCEL")" == "no" ]] || { echo "FAIL [cancelled event still in storefront]" >&2; exit 1; }

status "purchase on cancelled" 404 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_CANCEL}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
[[ "$(json_field "$TMP_DIR/body" error)" == "event_not_available" ]] || { echo "FAIL [purchase error code]" >&2; exit 1; }

status "edit price on cancelled" 409 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${E_CANCEL}" \
  -H "Content-Type: application/json" -d '{"priceCents":9000}'
[[ "$(json_field "$TMP_DIR/body" error)" == "event_cancelled" ]] || { echo "FAIL [edit price error code]" >&2; exit 1; }

status "edit capacity on cancelled" 409 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${E_CANCEL}" \
  -H "Content-Type: application/json" -d '{"capacity":10}'
[[ "$(json_field "$TMP_DIR/body" error)" == "event_cancelled" ]] || { echo "FAIL [edit capacity error code]" >&2; exit 1; }

status "republish cancelled" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/publish"
[[ "$(json_field "$TMP_DIR/body" error)" == "event_cancelled" ]] || { echo "FAIL [republish error code]" >&2; exit 1; }

status "second cancel" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E_CANCEL}/cancel"
[[ "$(json_field "$TMP_DIR/body" error)" == "event_cancelled" ]] || { echo "FAIL [second cancel error code]" >&2; exit 1; }

# 5. Wait past > 45s from T_SLOW purchase so late 0003 payment_jobs row fires; verify immutability (AC-F05-4).
ELAPSED_SINCE_SLOW="$(( $(now_ms) - T_SLOW_START_MS ))"
TARGET_WAIT_MS=46000
if (( ELAPSED_SINCE_SLOW < TARGET_WAIT_MS )); then
  REMAINING_SECS="$(node -e "process.stdout.write(((46000 - ${ELAPSED_SINCE_SLOW}) / 1000).toFixed(2))")"
  echo "  waiting ${REMAINING_SECS}s to pass 45s slow-gateway window..."
  sleep "$REMAINING_SECS"
fi

FINAL_ELAPSED_MS="$(( $(now_ms) - T_SLOW_START_MS ))"
[[ "$(ticket_status "$TMP_DIR/part.jar" "$T_SLOW")" == "cancelled" ]] || { echo "FAIL [T_SLOW overwritten after >45s]" >&2; exit 1; }
[[ "$(ticket_status "$TMP_DIR/part.jar" "$T_CONF")" == "refunded" ]] || { echo "FAIL [T_CONF overwritten after >45s]" >&2; exit 1; }

if docker compose -p "$COMPOSE_PROJECT_NAME" ps --status running --services 2>/dev/null | grep -qx postgres; then
  DONE_AT="$(docker compose -p "$COMPOSE_PROJECT_NAME" exec -T postgres \
    psql -U "${POSTGRES_USER:-catraca}" -d "${POSTGRES_DB:-catraca}" \
    -tAc "SELECT COALESCE(done_at::text, '') FROM payment_jobs WHERE ticket_id = '${T_SLOW}'")"
  if [[ -z "${DONE_AT// /}" ]]; then
    echo "FAIL [payment_jobs.done_at still NULL for ${T_SLOW} after ${FINAL_ELAPSED_MS}ms]" >&2
    exit 1
  fi
fi

echo "  0003 stayed cancelled at ${FINAL_ELAPSED_MS}ms (> 45s)"
echo "PASS: 50-cancellation (${BASE_URL})"
