#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:${PORT:-3000}}"
DEMO_PASS="${DEMO_PASS:-catraca123}"
PARTNER_KEY="${PARTNER_KEY:-demo-catraca-partner-key}"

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

wait_partner_ticket_status() {
  local ticket_id="$1" expected="$2" max_secs="$3"
  local start_ms cur_ms elapsed_ms st
  start_ms="$(now_ms)"
  while true; do
    status "partner ticket ${ticket_id}" 200 -H "X-Api-Key: ${PARTNER_KEY}" \
      "${BASE_URL}/api/partner/tickets/${ticket_id}"
    st="$(json_field "$TMP_DIR/body" status)"
    cur_ms="$(now_ms)"
    elapsed_ms="$((cur_ms - start_ms))"
    if [[ "$st" == "$expected" ]]; then
      echo "$elapsed_ms"
      return 0
    fi
    if (( elapsed_ms > max_secs * 1000 )); then
      echo "FAIL [partner ticket ${ticket_id}]: expected ${expected} within ${max_secs}s, still ${st}" >&2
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

STARTS="$(node -e 'process.stdout.write(new Date(Date.now() + 14 * 86400e3).toISOString())')"
RUN_TAG="$(date +%s)-$$"

# 1. Create & publish E1 (Org A, R$ 100,00, capacity 5) and E2 (Org B, R$ 100,00, capacity 3).
status "create E1" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Evento F06 E1 ${RUN_TAG}\",\"startsAt\":\"${STARTS}\",\"location\":\"Arena A\",\"capacity\":5,\"priceCents\":10000}"
E1="$(json_field "$TMP_DIR/body" id)"
status "publish E1" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/publish"

status "create E2" 201 -b "$TMP_DIR/orgb.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Evento F06 E2 ${RUN_TAG}\",\"startsAt\":\"${STARTS}\",\"location\":\"Arena B\",\"capacity\":3,\"priceCents\":10000}"
E2="$(json_field "$TMP_DIR/body" id)"
status "publish E2" 200 -b "$TMP_DIR/orgb.jar" -X POST "${BASE_URL}/api/organizer/events/${E2}/publish"

# 2. Sell T1 (storefront, 0001), T2 (partner, 0002 declined), T3 (partner, 0001) at 10000,
#    update E1 to 15000 & capacity 3, and sell T4 (partner, 0001) at 15000 (AC-F06-2).
status "buy T1 storefront" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E1}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T1_ID="$(json_field "$TMP_DIR/body" ticketId)"
C1="$(json_field "$TMP_DIR/body" code)"

status "buy T2 partner declined" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E1}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"t2@demo.catraca","cardNumber":"4000000000000002"}'
T2_ID="$(json_field "$TMP_DIR/body" ticketId)"
C2="$(json_field "$TMP_DIR/body" code)"

status "buy T3 partner confirmed" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E1}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"t3@demo.catraca","cardNumber":"4000000000000001"}'
T3_ID="$(json_field "$TMP_DIR/body" ticketId)"
C3_T3="$(json_field "$TMP_DIR/body" code)"

status "buy C3 on E2" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E2}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"e2@demo.catraca","cardNumber":"4000000000000001"}'
E2_T_ID="$(json_field "$TMP_DIR/body" ticketId)"
C3_OTHER="$(json_field "$TMP_DIR/body" code)"

wait_partner_ticket_status "$T1_ID" confirmed 6 >/dev/null
wait_partner_ticket_status "$T2_ID" declined 6 >/dev/null
wait_partner_ticket_status "$T3_ID" confirmed 6 >/dev/null
wait_partner_ticket_status "$E2_T_ID" confirmed 6 >/dev/null

status "patch E1 price and capacity" 200 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${E1}" \
  -H "Content-Type: application/json" -d '{"priceCents":15000,"capacity":3}'

status "buy T4 partner confirmed" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E1}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"t4@demo.catraca","cardNumber":"4000000000000001"}'
T4_ID="$(json_field "$TMP_DIR/body" ticketId)"
wait_partner_ticket_status "$T4_ID" confirmed 6 >/dev/null

status "dashboard E1 before check-in" 200 -b "$TMP_DIR/orga.jar" "${BASE_URL}/api/organizer/events/${E1}/dashboard"
[[ "$(json_field "$TMP_DIR/body" confirmedCount)" == "3" ]] || { echo "FAIL [confirmedCount != 3]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" pendingCount)" == "0" ]] || { echo "FAIL [pendingCount != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" checkedInCount)" == "0" ]] || { echo "FAIL [checkedInCount != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" availableSeats)" == "0" ]] || { echo "FAIL [availableSeats != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" revenueCents)" == "35000" ]] || { echo "FAIL [revenueCents != 35000]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" refundedCount)" == "0" ]] || { echo "FAIL [refundedCount != 0]" >&2; exit 1; }

# 3. Check-in precedence (AC-F06-1), RBAC/R13 (AC-F06-3), and Partner checkedIn reflection (AC-INT-12).
status "checkin visitor 401" 401 -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C1}\"}"
status "checkin participant 403" 403 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C1}\"}"
status "checkin foreign org 404" 404 -b "$TMP_DIR/orgb.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C1}\"}"
status "dashboard foreign org 404" 404 -b "$TMP_DIR/orgb.jar" "${BASE_URL}/api/organizer/events/${E1}/dashboard"

status "checkin empty 422" 422 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d '{"code":"   "}'
status "checkin unknown" 404 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d '{"code":"ZZZZZZZZ"}'
[[ "$(json_field "$TMP_DIR/body" message)" == "Ingresso inválido para este evento" ]] || { echo "FAIL [unknown message]" >&2; exit 1; }

status "checkin other event" 404 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C3_OTHER}\"}"
[[ "$(json_field "$TMP_DIR/body" message)" == "Ingresso inválido para este evento" ]] || { echo "FAIL [other event message]" >&2; exit 1; }

status "checkin declined C2" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C2}\"}"
[[ "$(json_field "$TMP_DIR/body" message)" == "Ingresso não confirmado" ]] || { echo "FAIL [declined message]" >&2; exit 1; }

status "checkin valid C1" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C1}\"}"
[[ "$(json_field "$TMP_DIR/body" message)" == "Entrada liberada" ]] || { echo "FAIL [valid C1 message]" >&2; exit 1; }

status "checkin duplicate C1" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C1}\"}"
[[ "$(json_field "$TMP_DIR/body" message)" == "Ingresso já utilizado" ]] || { echo "FAIL [duplicate C1 message]" >&2; exit 1; }

status "checkin valid partner T3" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E1}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C3_T3}\"}"
status "partner ticket T3 checkedIn" 200 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/tickets/${T3_ID}"
[[ "$(json_field "$TMP_DIR/body" checkedIn)" == "true" ]] || { echo "FAIL [T3 checkedIn != true]" >&2; exit 1; }

status "dashboard E1 after check-ins" 200 -b "$TMP_DIR/orga.jar" "${BASE_URL}/api/organizer/events/${E1}/dashboard"
[[ "$(json_field "$TMP_DIR/body" confirmedCount)" == "3" ]] || { echo "FAIL [confirmedCount changed after checkin]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" checkedInCount)" == "2" ]] || { echo "FAIL [checkedInCount != 2]" >&2; exit 1; }

# 4. Wave 4 convergence (AC-F06-4, AC-INT-13): Partner purchases T6 (0001) & T5 (0003), cancel E3, verify 45s immutability.
status "create E3" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Evento F06 E3 ${RUN_TAG}\",\"startsAt\":\"${STARTS}\",\"location\":\"Arena C\",\"capacity\":4,\"priceCents\":8000}"
E3="$(json_field "$TMP_DIR/body" id)"
status "publish E3" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E3}/publish"

status "buy T6 partner 0001" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E3}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"t6@demo.catraca","cardNumber":"4000000000000001"}'
T6_ID="$(json_field "$TMP_DIR/body" ticketId)"
C6="$(json_field "$TMP_DIR/body" code)"
wait_partner_ticket_status "$T6_ID" confirmed 6 >/dev/null

T5_START_MS="$(now_ms)"
status "buy T5 partner 0003" 202 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E3}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"t5@demo.catraca","cardNumber":"4000000000000003"}'
T5_ID="$(json_field "$TMP_DIR/body" ticketId)"

status "cancel E3" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E3}/cancel"

status "partner events list after cancel" 200 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/events"
node -e '
  const fs = require("node:fs");
  const events = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (events.some((e) => e.id === process.argv[2])) process.exit(1);
' "$TMP_DIR/body" "$E3" || { echo "FAIL [E3 still present in GET /api/partner/events]" >&2; exit 1; }

status "partner buy on cancelled E3" 404 -H "X-Api-Key: ${PARTNER_KEY}" \
  -X POST "${BASE_URL}/api/partner/events/${E3}/purchases" \
  -H "Content-Type: application/json" -d '{"buyerEmail":"late@demo.catraca","cardNumber":"4000000000000001"}'
[[ "$(json_field "$TMP_DIR/body" error)" == "event_not_available" ]] || { echo "FAIL [partner buy cancelled error]" >&2; exit 1; }

wait_partner_ticket_status "$T6_ID" refunded 10 >/dev/null
wait_partner_ticket_status "$T5_ID" cancelled 10 >/dev/null

status "dashboard E3 after cancel" 200 -b "$TMP_DIR/orga.jar" "${BASE_URL}/api/organizer/events/${E3}/dashboard"
[[ "$(json_field "$TMP_DIR/body" confirmedCount)" == "0" ]] || { echo "FAIL [E3 confirmedCount != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" pendingCount)" == "0" ]] || { echo "FAIL [E3 pendingCount != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" checkedInCount)" == "0" ]] || { echo "FAIL [E3 checkedInCount != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" availableSeats)" == "0" ]] || { echo "FAIL [E3 availableSeats != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" revenueCents)" == "0" ]] || { echo "FAIL [E3 revenueCents != 0]" >&2; exit 1; }
[[ "$(json_field "$TMP_DIR/body" refundedCount)" == "1" ]] || { echo "FAIL [E3 refundedCount != 1]" >&2; exit 1; }

status "checkin C6 on cancelled E3" 409 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${E3}/check-in" \
  -H "Content-Type: application/json" -d "{\"code\":\"${C6}\"}"
[[ "$(json_field "$TMP_DIR/body" message)" == "Evento cancelado" ]] || { echo "FAIL [C6 cancelled message]" >&2; exit 1; }

ELAPSED_T5="$(( $(now_ms) - T5_START_MS ))"
if (( ELAPSED_T5 < 46000 )); then
  REMAINING_SECS="$(node -e "process.stdout.write(((46000 - ${ELAPSED_T5}) / 1000).toFixed(2))")"
  echo "  waiting ${REMAINING_SECS}s to pass 45s slow-gateway window for partner T5..."
  sleep "$REMAINING_SECS"
fi

status "partner T5 after >45s" 200 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/tickets/${T5_ID}"
[[ "$(json_field "$TMP_DIR/body" status)" == "cancelled" ]] || { echo "FAIL [partner T5 changed after 45s]" >&2; exit 1; }

echo "PASS: 60-checkin-dashboard (${BASE_URL})"
