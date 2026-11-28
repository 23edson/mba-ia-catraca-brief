#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-catraca}"
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-3000}"
export DB_PORT="${DB_PORT:-54329}"
export DATABASE_URL="${DATABASE_URL:-postgres://catraca:catraca@127.0.0.1:${DB_PORT}/catraca}"

RUNTIME_DIR="$ROOT_DIR/.runtime"
PID_FILE="$RUNTIME_DIR/${COMPOSE_PROJECT_NAME}.pid"
LOG_FILE="$RUNTIME_DIR/${COMPOSE_PROJECT_NAME}.log"

is_port_listening() {
  local target_port="$1"
  node -e '
    const net = require("node:net");
    const socket = net.createConnection({ host: "127.0.0.1", port: Number(process.argv[1]) });
    socket.setTimeout(500);
    socket.once("connect", () => { socket.destroy(); process.exit(0); });
    socket.once("error", () => process.exit(1));
    socket.once("timeout", () => { socket.destroy(); process.exit(1); });
  ' "$target_port" >/dev/null 2>&1
}

is_project_server_pid() {
  local pid="$1"
  [[ -n "$pid" ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  local args
  args="$(ps -p "$pid" -o args= 2>/dev/null || true)"
  [[ "$args" == *"node"* && "$args" == *"apps/api/dist/server.js"* ]]
}

needs_build() {
  [[ "${FORCE_BUILD:-0}" == "1" ]] && return 0
  [[ ! -f "$ROOT_DIR/apps/api/dist/server.js" ]] && return 0
  [[ ! -f "$ROOT_DIR/apps/web/dist/index.html" ]] && return 0
  if find "$ROOT_DIR/apps/api/src" "$ROOT_DIR/apps/api/tsconfig.json" \
    -type f ! -name '*.test.ts' ! -name '*.spec.ts' -newer "$ROOT_DIR/apps/api/dist/server.js" \
    -print -quit | grep -q .; then
    return 0
  fi
  if find "$ROOT_DIR/apps/web/src" "$ROOT_DIR/apps/web/index.html" "$ROOT_DIR/apps/web/vite.config.ts" \
    -type f -newer "$ROOT_DIR/apps/web/dist/index.html" \
    -print -quit | grep -q .; then
    return 0
  fi
  return 1
}

# 1. Install dependencies reproducibly from clean clone
if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  if [[ ! -f "$ROOT_DIR/package-lock.json" ]]; then
    echo "Error: package-lock.json is required for reproducible clean-clone install." >&2
    exit 1
  fi
  npm ci
fi

# 2. If server for this COMPOSE_PROJECT_NAME is already running, stop it cleanly before restart
if [[ -f "$PID_FILE" ]]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if is_project_server_pid "$OLD_PID"; then
    kill -TERM "$OLD_PID" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$OLD_PID" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$OLD_PID" 2>/dev/null; then
      kill -KILL "$OLD_PID" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
    for _ in $(seq 1 25); do
      is_port_listening "$PORT" || break
      sleep 0.2
    done
  else
    rm -f "$PID_FILE"
  fi
fi

# 3. Check PORT and DB_PORT collisions before starting services
if is_port_listening "$PORT"; then
  echo "Error: PORT ${PORT} is already in use by another process." >&2
  exit 1
fi

POSTGRES_ALREADY_RUNNING=0
if docker compose -p "$COMPOSE_PROJECT_NAME" ps --status running --services 2>/dev/null | grep -qx postgres; then
  POSTGRES_ALREADY_RUNNING=1
fi

if [[ "$POSTGRES_ALREADY_RUNNING" -eq 0 ]] && is_port_listening "$DB_PORT"; then
  echo "Error: DB_PORT ${DB_PORT} is already in use by another process." >&2
  exit 1
fi

# 4. Start PostgreSQL and wait until healthy
if ! docker compose -p "$COMPOSE_PROJECT_NAME" up -d --wait postgres; then
  echo "Error: PostgreSQL failed to start for project ${COMPOSE_PROJECT_NAME} on DB_PORT ${DB_PORT}." >&2
  docker compose -p "$COMPOSE_PROJECT_NAME" logs --tail=30 postgres >&2 || true
  exit 1
fi

# 5. Build API + Web (incremental unless FORCE_BUILD=1 or sources changed)
if needs_build; then
  npm run build
fi

# 6. Run versioned SQL migrations and idempotent seed
npm run migrate -w apps/api
npm run seed -w apps/api

# 7. Start single-port Fastify server
mkdir -p "$RUNTIME_DIR"
nohup node "$ROOT_DIR/apps/api/dist/server.js" >"$LOG_FILE" 2>&1 < /dev/null &
SERVER_PID="$!"
echo "$SERVER_PID" >"$PID_FILE"

HEALTH_URL="http://${HOST}:${PORT}/api/health"
READY=0
for _ in $(seq 1 100); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "Error: server process exited unexpectedly while starting on PORT ${PORT}." >&2
    cat "$LOG_FILE" >&2 || true
    exit 1
  fi
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
done

if [[ "$READY" -ne 1 ]]; then
  kill -TERM "$SERVER_PID" 2>/dev/null || true
  rm -f "$PID_FILE"
  echo "Error: timed out waiting for ${HEALTH_URL}." >&2
  cat "$LOG_FILE" >&2 || true
  exit 1
fi

echo "Catraca ready at http://${HOST}:${PORT} (project=${COMPOSE_PROJECT_NAME}, db_port=${DB_PORT})"
