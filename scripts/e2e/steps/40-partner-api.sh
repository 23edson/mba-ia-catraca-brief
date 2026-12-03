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

status_exact() {
  local label="$1" expected_code="$2" expected_json="$3"
  shift 3
  local actual
  actual="$(curl -sS -o "$TMP_DIR/body" -w "%{http_code}" "$@")"
  if [[ "$actual" != "$expected_code" ]]; then
    echo "FAIL [${label}]: expected HTTP ${expected_code}, got HTTP ${actual}. Body: $(cat "$TMP_DIR/body")" >&2
    exit 1
  fi
  if [[ -n "$expected_json" ]]; then
    node -e '
      const fs = require("node:fs");
      const actual = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const expected = JSON.parse(process.argv[2]);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        console.error(`Mismatch: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
        process.exit(1);
      }
    ' "$TMP_DIR/body" "$expected_json" || {
      echo "FAIL [${label}]: unexpected JSON body: $(cat "$TMP_DIR/body")" >&2
      exit 1
    }
  fi
}

status() {
  local label="$1" expected_code="$2"
  shift 2
  status_exact "$label" "$expected_code" "" "$@"
}

json_field() {
  node -e '
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const cur = process.argv[2].split(".").reduce((acc, k) => acc?.[k], data);
    if (cur === undefined || cur === null) process.exit(1);
    process.stdout.write(String(cur));
  ' "$1" "$2"
}

partner_event_seats() {
  local event_id="$1"
  status "partner events list" 200 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/events"
  node -e '
    const fs = require("node:fs");
    const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (!Array.isArray(list)) process.exit(1);
    const ev = list.find((e) => e.id === process.argv[2]);
    if (!ev) process.exit(1);
    const keys = Object.keys(ev).sort().join(",");
    if (keys !== "availableSeats,id,name,priceCents,startsAt") {
      console.error("Unexpected event keys:", keys);
      process.exit(1);
    }
    process.stdout.write(String(ev.availableSeats));
  ' "$TMP_DIR/body" "$event_id"
}

storefront_event_seats() {
  local event_id="$1"
  status "storefront events list" 200 "${BASE_URL}/api/events"
  node -e '
    const fs = require("node:fs");
    const { events } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const ev = events.find((e) => e.id === process.argv[2]);
    if (!ev) process.exit(1);
    process.stdout.write(String(ev.availableSeats));
  ' "$TMP_DIR/body" "$event_id"
}

wait_partner_ticket_status() {
  local ticket_id="$1" expected="$2" max_secs="$3"
  local start_ms elapsed_ms st
  start_ms="$(now_ms)"
  while true; do
    status "poll partner ticket ${ticket_id}" 200 \
      -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/tickets/${ticket_id}"
    node -e '
      const fs = require("node:fs");
      const t = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const keys = Object.keys(t).sort().join(",");
      if (keys !== "checkedIn,code,eventId,status,ticketId") {
        console.error("Unexpected ticket keys:", keys);
        process.exit(1);
      }
    ' "$TMP_DIR/body"
    st="$(json_field "$TMP_DIR/body" status)"
    elapsed_ms="$(( $(now_ms) - start_ms ))"
    if [[ "$st" == "$expected" ]]; then
      echo "$elapsed_ms"
      return 0
    fi
    if (( elapsed_ms > max_secs * 1000 )); then
      echo "FAIL [partner ticket ${ticket_id}]: expected ${expected} within ${max_secs}s, still ${st}" >&2
      exit 1
    fi
    sleep 0.2
  done
}

# 1. Login Organizador A and Participante Demo for setup & cookie-isolation checks.
status "login orga" 200 -c "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/auth/login" \
  -H "Content-Type: application/json" -d "{\"email\":\"orga@demo.catraca\",\"password\":\"${DEMO_PASS}\"}"
status "login participante" 200 -c "$TMP_DIR/part.jar" -X POST "${BASE_URL}/api/auth/login" \
  -H "Content-Type: application/json" -d "{\"email\":\"participante@demo.catraca\",\"password\":\"${DEMO_PASS}\"}"

RUN_TAG="$(now_ms)-$$"
STARTS="$(node -e 'process.stdout.write(new Date(Date.now() + 12 * 86400 * 1000).toISOString())')"

create_draft() {
  local name="$1" cap="$2" price="$3"
  status "create ${name}" 201 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events" \
    -H "Content-Type: application/json" \
    -d "{\"name\":\"${name}\",\"startsAt\":\"${STARTS}\",\"location\":\"Sala F04\",\"capacity\":${cap},\"priceCents\":${price}}"
  json_field "$TMP_DIR/body" id
}

publish_event() {
  local eid="$1"
  status "publish ${eid}" 200 -b "$TMP_DIR/orga.jar" -X POST "${BASE_URL}/api/organizer/events/${eid}/publish"
}

# 2. Draft exclusion & immediate published visibility on GET /api/partner/events (AC-F04-2, AC-INT-06).
E_DRAFT="$(create_draft "E2E F04 Draft ${RUN_TAG}" 2 10000)"
status "partner events before publish" 200 -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/events"
node -e '
  const fs = require("node:fs");
  const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (!Array.isArray(list)) process.exit(1);
  if (list.some((e) => e.id === process.argv[2])) process.exit(1);
' "$TMP_DIR/body" "$E_DRAFT" || { echo "FAIL [draft event leaked on /api/partner/events]" >&2; exit 1; }

# Draft event purchase returns 404 event_not_available
status_exact "buy draft event" 404 '{"error":"event_not_available"}' \
  -X POST "${BASE_URL}/api/partner/events/${E_DRAFT}/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"ana@example.com","cardNumber":"4000000000000001"}'

publish_event "$E_DRAFT"
[[ "$(partner_event_seats "$E_DRAFT")" == "2" ]] || { echo "FAIL [published seats mismatch]" >&2; exit 1; }

# 3. 401 unauthorized on all 3 routes for missing key, wrong key, session cookies, and malformed JSON (AC-F04-1, AC-INT-04).
for auth_case in "none" "wrong" "orga_cookie" "part_cookie"; do
  extra_args=()
  case "$auth_case" in
    wrong) extra_args=(-H "X-Api-Key: invalid-key") ;;
    orga_cookie) extra_args=(-b "$TMP_DIR/orga.jar") ;;
    part_cookie) extra_args=(-b "$TMP_DIR/part.jar") ;;
  esac

  status_exact "401 events (${auth_case})" 401 '{"error":"unauthorized"}' \
    "${extra_args[@]}" "${BASE_URL}/api/partner/events"
  status_exact "401 purchases (${auth_case})" 401 '{"error":"unauthorized"}' \
    "${extra_args[@]}" -X POST "${BASE_URL}/api/partner/events/${E_DRAFT}/purchases" \
    -H "Content-Type: application/json" -d '{"buyerEmail":"ana@example.com","cardNumber":"4000000000000001"}'
  status_exact "401 ticket (${auth_case})" 401 '{"error":"unauthorized"}' \
    "${extra_args[@]}" "${BASE_URL}/api/partner/tickets/tkt_missing"
done

# Missing/wrong key + malformed JSON or text/plain -> still 401 before body parsing
status_exact "401 missing key + bad JSON" 401 '{"error":"unauthorized"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_missing/purchases" \
  -H "Content-Type: application/json" --data-raw "{bad"
status_exact "401 wrong key + bad JSON" 401 '{"error":"unauthorized"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_missing/purchases" \
  -H "X-Api-Key: wrong-key" -H "Content-Type: application/json" --data-raw "{bad"
status_exact "401 wrong key + text/plain" 401 '{"error":"unauthorized"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_missing/purchases" \
  -H "X-Api-Key: wrong-key" -H "Content-Type: text/plain" --data-raw "raw"

# 4. 422 invalid_request precedes 404 event_not_available (AC-F04-3).
status_exact "422 malformed JSON" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" --data-raw "{bad"
status_exact "422 empty body" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" --data-raw ""
status_exact "422 text/plain" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: text/plain" --data-raw "hello"
status_exact "422 JSON null" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" --data-raw "null"
status_exact "422 empty object" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" -d '{}'
status_exact "422 missing buyerEmail" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
status_exact "422 invalid email" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"not-an-email","cardNumber":"4000000000000001"}'
status_exact "422 short cardNumber" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"ana@example.com","cardNumber":"123"}'
status_exact "422 spaced cardNumber" 422 '{"error":"invalid_request"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"ana@example.com","cardNumber":"4000 0000 0000 0001"}'

# 404 event_not_available for nonexistent event with valid payload
status_exact "404 nonexistent event" 404 '{"error":"event_not_available"}' \
  -X POST "${BASE_URL}/api/partner/events/evt_does_not_exist/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"ana@example.com","cardNumber":"4000000000000001"}'

# 5. Fast 0001 confirmation <= 5s, 0002 decline seat release, sold_out 409, and cross-channel ticket lookup.
status "partner buy 0001" 202 \
  -X POST "${BASE_URL}/api/partner/events/${E_DRAFT}/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"partner1@example.com","cardNumber":"4000000000000001"}'
node -e '
  const fs = require("node:fs");
  const b = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (Object.keys(b).sort().join(",") !== "code,status,ticketId" || b.status !== "pending") {
    process.exit(1);
  }
' "$TMP_DIR/body" || { echo "FAIL [202 keys/status]" >&2; exit 1; }
T_PARTNER_CONF="$(json_field "$TMP_DIR/body" ticketId)"

[[ "$(partner_event_seats "$E_DRAFT")" == "1" ]] || { echo "FAIL [partner seats after T_PARTNER_CONF]" >&2; exit 1; }
[[ "$(storefront_event_seats "$E_DRAFT")" == "1" ]] || { echo "FAIL [storefront seats after T_PARTNER_CONF]" >&2; exit 1; }

CONF_MS="$(wait_partner_ticket_status "$T_PARTNER_CONF" confirmed 5)"
echo "  Partner 0001 confirmed in ${CONF_MS}ms"

# Second seat bought with 0002 -> fills event (sold_out 409), then declines and releases seat
status "partner buy 0002" 202 \
  -X POST "${BASE_URL}/api/partner/events/${E_DRAFT}/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"partner2@example.com","cardNumber":"4000000000000002"}'
T_PARTNER_DECL="$(json_field "$TMP_DIR/body" ticketId)"

[[ "$(partner_event_seats "$E_DRAFT")" == "0" ]] || { echo "FAIL [seats 0 while 0002 pending]" >&2; exit 1; }
status_exact "409 sold_out while 0002 pending" 409 '{"error":"sold_out"}' \
  -X POST "${BASE_URL}/api/partner/events/${E_DRAFT}/purchases" \
  -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
  -d '{"buyerEmail":"extra@example.com","cardNumber":"4000000000000001"}'

DECL_MS="$(wait_partner_ticket_status "$T_PARTNER_DECL" declined 5)"
echo "  Partner 0002 declined in ${DECL_MS}ms"
[[ "$(partner_event_seats "$E_DRAFT")" == "1" ]] || { echo "FAIL [partner seat not released after 0002]" >&2; exit 1; }
[[ "$(storefront_event_seats "$E_DRAFT")" == "1" ]] || { echo "FAIL [storefront seat not released after 0002]" >&2; exit 1; }

# Cross-channel: buy remaining seat via storefront participant and query via GET /api/partner/tickets/:ticketId
status "storefront buy on shared event" 202 -b "$TMP_DIR/part.jar" \
  -X POST "${BASE_URL}/api/events/${E_DRAFT}/purchases" \
  -H "Content-Type: application/json" -d '{"cardNumber":"4000000000000001"}'
T_WEB="$(json_field "$TMP_DIR/body" ticketId)"
T_WEB_CODE="$(json_field "$TMP_DIR/body" code)"

status "partner lookup storefront ticket" 200 \
  -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/tickets/${T_WEB}"
node -e '
  const fs = require("node:fs");
  const t = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const keys = Object.keys(t).sort().join(",");
  if (keys !== "checkedIn,code,eventId,status,ticketId") process.exit(1);
  if (t.ticketId !== process.argv[2] || t.code !== process.argv[3] || t.eventId !== process.argv[4] || t.checkedIn !== false) {
    process.exit(1);
  }
' "$TMP_DIR/body" "$T_WEB" "$T_WEB_CODE" "$E_DRAFT" || {
  echo "FAIL [cross-channel ticket lookup]: $(cat "$TMP_DIR/body")" >&2
  exit 1
}

status_exact "404 unknown ticket" 404 '{"error":"ticket_not_found"}' \
  -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/partner/tickets/tkt_does_not_exist"

# 6. Two consecutive rounds of 30 simultaneous Partner API purchases on fresh 5-seat events (AC-F04-4, R07).
for round in 1 2; do
  E_BURST="$(create_draft "E2E F04 Burst R${round} ${RUN_TAG}" 5 5000)"
  publish_event "$E_BURST"

  seq 30 | xargs -P 30 -I{} curl -sS -o "$TMP_DIR/burst_${round}_{}.json" -w "%{http_code}\n" \
    -X POST "${BASE_URL}/api/partner/events/${E_BURST}/purchases" \
    -H "X-Api-Key: ${PARTNER_KEY}" \
    -H "Content-Type: application/json" \
    -d "{\"buyerEmail\":\"burst-r${round}-{}@example.com\",\"cardNumber\":\"4000000000000001\"}" \
    > "$TMP_DIR/burst_${round}.codes"

  COUNT_202="$(grep -c '^202$' "$TMP_DIR/burst_${round}.codes" || true)"
  COUNT_409="$(grep -c '^409$' "$TMP_DIR/burst_${round}.codes" || true)"
  if [[ "$COUNT_202" != "5" || "$COUNT_409" != "25" ]]; then
    echo "FAIL [partner burst round ${round}]: expected 5x 202 and 25x 409, got ${COUNT_202}x 202 and ${COUNT_409}x 409" >&2
    cat "$TMP_DIR/burst_${round}.codes" >&2
    exit 1
  fi

  node -e '
    const fs = require("node:fs");
    const dir = process.argv[1];
    const round = process.argv[2];
    let ok202 = 0;
    let soldOut409 = 0;
    for (let i = 1; i <= 30; i += 1) {
      const body = JSON.parse(fs.readFileSync(`${dir}/burst_${round}_${i}.json`, "utf8"));
      const keys = Object.keys(body).sort().join(",");
      if (keys === "code,status,ticketId" && body.status === "pending") {
        ok202 += 1;
      } else if (JSON.stringify(body) === JSON.stringify({ error: "sold_out" })) {
        soldOut409 += 1;
      } else {
        console.error("Unexpected burst body:", body);
        process.exit(1);
      }
    }
    if (ok202 !== 5 || soldOut409 !== 25) process.exit(1);
  ' "$TMP_DIR" "$round" || { echo "FAIL [partner burst round ${round} payload validation]" >&2; exit 1; }

  [[ "$(partner_event_seats "$E_BURST")" == "0" ]] || { echo "FAIL [partner burst round ${round} seats]" >&2; exit 1; }
  status_exact "409 attempt 31 round ${round}" 409 '{"error":"sold_out"}' \
    -X POST "${BASE_URL}/api/partner/events/${E_BURST}/purchases" \
    -H "X-Api-Key: ${PARTNER_KEY}" -H "Content-Type: application/json" \
    -d '{"buyerEmail":"extra31@example.com","cardNumber":"4000000000000001"}'
  echo "  Partner burst round ${round}: 5x 202 + 25x 409 verified"
done

echo "PASS: 40-partner-api (${BASE_URL})"
