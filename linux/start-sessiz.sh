#!/usr/bin/env bash
set -euo pipefail

# Symlinkdən çağırıldıqda (məs: ~/.local/bin/sessiz) real layihə qovluğunu tap
SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
APP_DIR="$(cd -P "$(dirname "$SOURCE")/.." && pwd)"
cd "$APP_DIR"

if [ ! -d "node_modules" ]; then
  npm install
fi

if [ ! -d "dist" ]; then
  npm run build
fi

PORT="${PORT:-3000}"

# tsx ilə icra edirik ki, Kali/Debian/Ubuntu-da Node 20/22/24 hamısında stabil işləsin
NODE_ENV=production ./node_modules/.bin/tsx server.ts &
SERVER_PID=$!

cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Server hazır olana qədər gözlə
for _ in $(seq 1 30); do
  if curl -fsS "http://localhost:${PORT}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.3
done

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://localhost:${PORT}" >/dev/null 2>&1 || true
fi

wait "$SERVER_PID"
