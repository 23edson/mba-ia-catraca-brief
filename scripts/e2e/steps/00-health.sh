#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"

# 1. Health endpoint returns 200 with ok status and ok db
HEALTH_RESP="$(curl -fsS -w '\n%{http_code}' "${BASE_URL}/api/health")"
HEALTH_CODE="$(echo "$HEALTH_RESP" | tail -n1)"
HEALTH_BODY="$(echo "$HEALTH_RESP" | sed '$d')"
if [[ "$HEALTH_CODE" != "200" ]] || ! echo "$HEALTH_BODY" | grep -q '"status":"ok"' || ! echo "$HEALTH_BODY" | grep -q '"db":"ok"'; then
  echo "FAIL: /api/health returned HTTP ${HEALTH_CODE}: ${HEALTH_BODY}" >&2
  exit 1
fi

# 2. SPA root returns 200 HTML
ROOT_HEADERS="$(curl -fsSI "${BASE_URL}/")"
if ! echo "$ROOT_HEADERS" | grep -iq 'content-type:.*text/html'; then
  echo "FAIL: GET / did not return text/html" >&2
  exit 1
fi

# 3. Unknown /api route returns 404 JSON (not HTML fallback)
API404_RESP="$(curl -sS -w '\n%{http_code}' "${BASE_URL}/api/nonexistent-e2e-check")"
API404_CODE="$(echo "$API404_RESP" | tail -n1)"
API404_BODY="$(echo "$API404_RESP" | sed '$d')"
if [[ "$API404_CODE" != "404" ]] || ! echo "$API404_BODY" | grep -q '"error":"not_found"'; then
  echo "FAIL: unknown /api route returned HTTP ${API404_CODE}: ${API404_BODY}" >&2
  exit 1
fi

echo "PASS: 00-health (${BASE_URL})"
