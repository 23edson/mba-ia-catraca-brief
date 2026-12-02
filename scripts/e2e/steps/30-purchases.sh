#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BASE_URL="${BASE_URL:-http://127.0.0.1:${PORT:-3000}}"
DEMO_PASS="${DEMO_PASS:-catraca123}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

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

event_seats() {
  local event_id="$1"
  status "list events" 200 "${BASE_URL}/api/events"
  node -e '
    const fs = require("node:fs");
    const { events } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const ev = events.find((e) => e.id === process.argv[2]);
    if (!ev) process.exit(1);
    process.stdout.write(String(ev.availableSeats));
  ' "$TMP_DIR/body" "$event_id"
}

ticket_field() {
  local cookie_jar="$1" ticket_id="$2" field="$3"
  status "my tickets" 200 -b "$cookie_jar" "${BASE_URL}/api/me/tickets"
  node -e '
    const fs = require("node:fs");
    const { tickets } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const t = tickets.find((x) => x.ticketId === process.argv[2]);
    if (!t || t[process.argv[3]] === undefined) process.exit(1);
    process.stdout.write(String(t[process.argv[3]]));
  ' "$TMP_DIR/body" "$ticket_id" "$field"
}

wait_ticket_status() {
  local cookie_jar="$1" ticket_id="$2" expected="$3" max_secs="$4"
  local start_ms now_ms elapsed_ms st
  start_ms="$(date +%s%3N)"
  while true; do
    st="$(ticket_field "$cookie_jar" "$ticket_id" status)"
    now_ms="$(date +%s%3N)"
    elapsed_ms="$((now_ms - start_ms))"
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

# 1. Authenticate Organizer A and register a fresh participant (AC-INT-03).
status "login orga" 200 -c "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/auth/login" \
  -H "Content-Type: application/json" -d "{\"email\":\"orga@demo.catraca\",\"password\":\"${DEMO_PASS}\"}"

RUN_TAG="$(date +%s)-$$"
PART_EMAIL="e2e-f03-${RUN_TAG}@example.com"
status "register participant" 201 -c "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/auth/register" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Participante F03\",\"email\":\"${PART_EMAIL}\",\"password\":\"senha1234\"}"

STARTS="$(date -u -d '+10 days' +%Y-%m-%dT%H:%M:%S.000Z)"

create_published() {
  local name="$1" cap="$2" price="$3"
  status "create ${name}" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
    -H "Content-Type: application/json" \
    -d "{\"name\":\"${name}\",\"startsAt\":\"${STARTS}\",\"location\":\"Bar F03\",\"capacity\":${cap},\"priceCents\":${price}}"
  local eid
  eid="$(json_field "$TMP_DIR/body" id)"
  status "publish ${name}" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${eid}/publish"
  echo "$eid"
}

# 2. Fast approval (0001 <= 5s) + fast decline (0002 releases seat) + capacity & price snapshot (R03).
E_MAIN="$(create_published "E2E F03 Main ${RUN_TAG}" 2 10000)"
[[ "$(event_seats "$E_MAIN")" == "2" ]] || { echo "FAIL [initial seats]" >&2; exit 1; }

status "buy 0001" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_MAIN}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T1="$(json_field "$TMP_DIR/body" ticketId)"
[[ "$(json_field "$TMP_DIR/body" status)" == "pending" ]] || { echo "FAIL [T1 initial pending]" >&2; exit 1; }
[[ "$(event_seats "$E_MAIN")" == "1" ]] || { echo "FAIL [seats after T1]" >&2; exit 1; }

T1_MS="$(wait_ticket_status "$TMP_DIR/part.jar" "$T1" confirmed 5)"
echo "  0001 confirmed in ${T1_MS}ms"

status "buy 0002" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_MAIN}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000002"}'
T2="$(json_field "$TMP_DIR/body" ticketId)"
[[ "$(event_seats "$E_MAIN")" == "0" ]] || { echo "FAIL [seats 0 while T2 pending]" >&2; exit 1; }

status "buy sold_out" 409 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_MAIN}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
[[ "$(json_field "$TMP_DIR/body" error)" == "sold_out" ]] || { echo "FAIL [sold_out code]" >&2; exit 1; }

T2_MS="$(wait_ticket_status "$TMP_DIR/part.jar" "$T2" declined 5)"
echo "  0002 declined in ${T2_MS}ms"
[[ "$(event_seats "$E_MAIN")" == "1" ]] || { echo "FAIL [seat not released after decline]" >&2; exit 1; }

# Occupy second seat so 2 seats are occupied, then test capacity reduction (409) & increase + price snapshot.
status "buy 0001 #2" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_MAIN}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T3="$(json_field "$TMP_DIR/body" ticketId)"
wait_ticket_status "$TMP_DIR/part.jar" "$T3" confirmed 5 >/dev/null

status "reduce capacity below occupied" 409 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${E_MAIN}" \
  -H "Content-Type: application/json" -d '{"capacity":1,"priceCents":15000}'
[[ "$(json_field "$TMP_DIR/body" error)" == "capacity_below_occupied" ]] || { echo "FAIL [capacity_below_occupied]" >&2; exit 1; }
status "verify rollback" 200 -b "$TMP_DIR/orga.jar" "${BASE_URL}/api/organizer/events/${E_MAIN}"
[[ "$(json_field "$TMP_DIR/body" priceCents)" == "10000" ]] || { echo "FAIL [price not rolled back]" >&2; exit 1; }

status "increase capacity and price" 200 -b "$TMP_DIR/orga.jar" -X PATCH "${BASE_URL}/api/organizer/events/${E_MAIN}" \
  -H "Content-Type: application/json" -d '{"capacity":3,"priceCents":15000}'
status "buy after price change" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_MAIN}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T4="$(json_field "$TMP_DIR/body" ticketId)"
[[ "$(ticket_field "$TMP_DIR/part.jar" "$T1" priceCents)" == "10000" ]] || { echo "FAIL [T1 historical price]" >&2; exit 1; }
[[ "$(ticket_field "$TMP_DIR/part.jar" "$T4" priceCents)" == "15000" ]] || { echo "FAIL [T4 new price]" >&2; exit 1; }

# 3. Concurrency burst: 30 simultaneous purchases on a 5-seat event -> 5x 202 and 25x 409 (R07).
E_BURST="$(create_published "E2E F03 Burst ${RUN_TAG}" 5 1000)"
seq 30 | xargs -P 30 -I{} curl -sS -o /dev/null -w "%{http_code}\n" \
  -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_BURST}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}' \
  > "$TMP_DIR/burst.codes"
COUNT_202="$(grep -c '^202$' "$TMP_DIR/burst.codes" || true)"
COUNT_409="$(grep -c '^409$' "$TMP_DIR/burst.codes" || true)"
if [[ "$COUNT_202" != "5" || "$COUNT_409" != "25" ]]; then
  echo "FAIL [burst]: expected 5x 202 and 25x 409, got ${COUNT_202}x 202 and ${COUNT_409}x 409" >&2
  exit 1
fi
[[ "$(event_seats "$E_BURST")" == "0" ]] || { echo "FAIL [burst seats]" >&2; exit 1; }

# 4. Restart durability: create 0003 slow job, restart API via up.sh, verify resolution after run_at (ADR-002).
E_RESTART="$(create_published "E2E F03 Restart ${RUN_TAG}" 2 5000)"
status "buy 0003 before restart" 202 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_RESTART}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000003"}'
T_SLOW="$(json_field "$TMP_DIR/body" ticketId)"

"$ROOT_DIR/scripts/up.sh" >/dev/null
[[ "$(ticket_field "$TMP_DIR/part.jar" "$T_SLOW" status)" == "pending" ]] || { echo "FAIL [T_SLOW not pending after restart]" >&2; exit 1; }
SLOW_MS="$(wait_ticket_status "$TMP_DIR/part.jar" "$T_SLOW" confirmed 42)"
echo "  0003 resolved after API restart in ${SLOW_MS}ms"

# 5. Logout revokes participant access (AC-INT-03).
status "logout participant" 200 -b "$TMP_DIR/part.jar" -c "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/auth/logout"
status "me/tickets after logout" 401 -b "$TMP_DIR/part.jar" "${BASE_URL}/api/me/tickets"
status "purchase after logout" 401 -b "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/events/${E_RESTART}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'

echo "PASS: 30-purchases (${BASE_URL})"
