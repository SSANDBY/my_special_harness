#!/usr/bin/env bash
# Ultimate Harness — start backend (:8787) + frontend (:5173)
cd "$(dirname "$0")"

PORT=${PORT:-8787}
BPID=""
FPID=""

cleanup() {
  [ -n "$BPID" ] && kill "$BPID" 2>/dev/null
  [ -n "$FPID" ] && kill "$FPID" 2>/dev/null
}
trap cleanup EXIT INT TERM

# --- backend ---
if curl -sf "http://localhost:$PORT/api/workspace" >/dev/null 2>&1; then
  echo "• backend already running on :$PORT"
else
  echo "• starting backend on :$PORT …"
  node server.mjs > /tmp/ultimate-harness-backend.log 2>&1 &
  BPID=$!
  for i in $(seq 1 50); do
    curl -sf "http://localhost:$PORT/api/workspace" >/dev/null 2>&1 && break
    sleep 0.2
  done
  curl -sf "http://localhost:$PORT/api/workspace" >/dev/null 2>&1 \
    && echo "• backend ready" \
    || { echo "✗ backend failed — see /tmp/ultimate-harness-backend.log"; exit 1; }
fi

# --- frontend ---
if curl -sf "http://localhost:5173" >/dev/null 2>&1; then
  echo "• frontend already running on :5173"
else
  echo "• starting frontend on :5173 …"
  npm run dev > /tmp/ultimate-harness-frontend.log 2>&1 &
  FPID=$!
  for i in $(seq 1 50); do
    curl -sf "http://localhost:5173" >/dev/null 2>&1 && break
    sleep 0.2
  done
  curl -sf "http://localhost:5173" >/dev/null 2>&1 \
    && echo "• frontend ready" \
    || { echo "✗ frontend failed — see /tmp/ultimate-harness-frontend.log"; exit 1; }
fi

echo ""
echo "  Ultimate Harness → http://localhost:5173"
echo "  Ctrl+C to stop"
echo ""

command -v xdg-open >/dev/null 2>&1 && xdg-open "http://localhost:5173" >/dev/null 2>&1 &

wait
