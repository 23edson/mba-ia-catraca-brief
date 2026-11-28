#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
DEMO_PASS="${DEMO_PASS:-catraca123}"
PARTNER_KEY="${PARTNER_KEY:-demo-catraca-partner-key}"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

expect_status() {
  local expected="$1"
  local actual="$2"
  local label="$3"
  local body="${4:-}"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL [${label}]: expected HTTP ${expected}, got HTTP ${actual}. Body: ${body}" >&2
    exit 1
  fi
}

request_status() {
  local out_file="$1"
  shift
  curl -sS -o "$out_file" -w "%{http_code}" "$@"
}

# 1. Seeded accounts authenticate via POST /api/auth/login
for email in "orga@demo.catraca" "orgb@demo.catraca" "participante@demo.catraca"; do
  jar="${TMP_DIR}/${email}.cookies"
  body_file="${TMP_DIR}/${email}.body"
  code="$(request_status "$body_file" -c "$jar" -X POST "${BASE_URL}/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"email\":\"${email}\",\"password\":\"${DEMO_PASS}\"}")"
  expect_status "200" "$code" "login ${email}" "$(cat "$body_file")"

  me_body="${TMP_DIR}/${email}.me"
  me_code="$(request_status "$me_body" -b "$jar" "${BASE_URL}/api/auth/me")"
  expect_status "200" "$me_code" "me ${email}" "$(cat "$me_body")"
done

# 2. Register new participant (with ignored role escalation) + case-variant duplicate 409
UNIQUE_EMAIL="e2e.user.$(date +%s).$$@example.com"
UPPER_EMAIL="  ${UNIQUE_EMAIL^^}  "
REG_JAR="${TMP_DIR}/reg.cookies"
REG_BODY="${TMP_DIR}/reg.body"

reg_code="$(request_status "$REG_BODY" -c "$REG_JAR" -X POST "${BASE_URL}/api/auth/register" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Participante E2E\",\"email\":\"${UNIQUE_EMAIL}\",\"password\":\"senha123\",\"role\":\"organizer\"}")"
expect_status "201" "$reg_code" "register participant" "$(cat "$REG_BODY")"
if ! grep -q '"role":"participant"' "$REG_BODY"; then
  echo "FAIL [register role]: expected role participant, got: $(cat "$REG_BODY")" >&2
  exit 1
fi

dup_body="${TMP_DIR}/dup.body"
dup_code="$(request_status "$dup_body" -X POST "${BASE_URL}/api/auth/register" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Duplicado\",\"email\":\"${UPPER_EMAIL}\",\"password\":\"senha123\"}")"
expect_status "409" "$dup_code" "duplicate case-variant register" "$(cat "$dup_body")"
if ! grep -q 'Este e-mail já está cadastrado\.' "$dup_body"; then
  echo "FAIL [duplicate message]: unexpected 409 body: $(cat "$dup_body")" >&2
  exit 1
fi

# 3. Logout invalidates session immediately; cookie-less logout is idempotent
logout_body="${TMP_DIR}/logout.body"
logout_code="$(request_status "$logout_body" -b "$REG_JAR" -X POST "${BASE_URL}/api/auth/logout")"
expect_status "200" "$logout_code" "logout" "$(cat "$logout_body")"

replayed_body="${TMP_DIR}/replayed.body"
replayed_code="$(request_status "$replayed_body" -b "$REG_JAR" "${BASE_URL}/api/auth/me")"
expect_status "401" "$replayed_code" "replayed cookie after logout" "$(cat "$replayed_body")"

nocookie_body="${TMP_DIR}/nocookie.body"
nocookie_code="$(request_status "$nocookie_body" -X POST "${BASE_URL}/api/auth/logout")"
expect_status "200" "$nocookie_code" "logout without cookie" "$(cat "$nocookie_body")"

# 4. Malformed cookie -> 401; invalid Content-Type login -> 422
malformed_body="${TMP_DIR}/malformed.body"
malformed_code="$(request_status "$malformed_body" -H "Cookie: catraca_session=%%%bad%%%" "${BASE_URL}/api/auth/me")"
expect_status "401" "$malformed_code" "malformed cookie" "$(cat "$malformed_body")"

badct_body="${TMP_DIR}/badct.body"
badct_code="$(request_status "$badct_body" -X POST "${BASE_URL}/api/auth/login" \
  -H "Content-Type: text/plain" -d "not-json")"
expect_status "422" "$badct_code" "login text/plain" "$(cat "$badct_body")"

# 5. R13 organizer RBAC & partner key isolation on /api/organizer/me
org_visitor_body="${TMP_DIR}/org_visitor.body"
expect_status "401" "$(request_status "$org_visitor_body" "${BASE_URL}/api/organizer/me")" "organizer visitor" "$(cat "$org_visitor_body")"

org_key_body="${TMP_DIR}/org_key.body"
expect_status "401" "$(request_status "$org_key_body" -H "X-Api-Key: ${PARTNER_KEY}" "${BASE_URL}/api/organizer/me")" "organizer with X-Api-Key" "$(cat "$org_key_body")"

org_part_body="${TMP_DIR}/org_part.body"
expect_status "403" "$(request_status "$org_part_body" -b "${TMP_DIR}/participante@demo.catraca.cookies" "${BASE_URL}/api/organizer/me")" "organizer as participant" "$(cat "$org_part_body")"

org_ok_body="${TMP_DIR}/org_ok.body"
expect_status "200" "$(request_status "$org_ok_body" -b "${TMP_DIR}/orga@demo.catraca.cookies" "${BASE_URL}/api/organizer/me")" "organizer as Organizador A" "$(cat "$org_ok_body")"

echo "PASS: 10-auth (${BASE_URL})"
