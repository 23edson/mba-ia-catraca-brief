#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-catraca}"
PORT="${PORT:-3000}"

PID_FILE="$ROOT_DIR/.runtime/${COMPOSE_PROJECT_NAME}.pid"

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

if [[ -f "$PID_FILE" ]]; then
  SERVER_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if is_project_server_pid "$SERVER_PID"; then
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$SERVER_PID" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$SERVER_PID" 2>/dev/null; then
      kill -KILL "$SERVER_PID" 2>/dev/null || true
    fi
    for _ in $(seq 1 25); do
      is_port_listening "$PORT" || break
      sleep 0.2
    done
  fi
  rm -f "$PID_FILE"
fi

docker compose -p "$COMPOSE_PROJECT_NAME" down >/dev/null 2>&1 || true
echo "Catraca stopped (project=${COMPOSE_PROJECT_NAME})"
