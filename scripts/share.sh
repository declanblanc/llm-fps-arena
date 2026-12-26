#!/usr/bin/env bash
# Starts the game in the background (if it isn't running) plus a public Cloudflare quick tunnel,
# then prints the URL to send to friends. Stop everything with: npm run stop
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-3000}"
mkdir -p runtime/logs

detached() {
  if command -v setsid > /dev/null; then exec nohup setsid "$@"; else exec nohup "$@"; fi
}

if curl -sf -o /dev/null "http://localhost:$PORT/"; then
  echo "Game already running on port $PORT."
else
  echo "Starting the game..."
  detached node supervisor/index.js >> runtime/logs/supervisor.log 2>&1 < /dev/null &
  echo $! > runtime/supervisor.pid
  for _ in $(seq 1 60); do curl -sf -o /dev/null "http://localhost:$PORT/" && break; sleep 0.5; done
  curl -sf -o /dev/null "http://localhost:$PORT/" || { echo "Game failed to start. See runtime/logs/supervisor.log"; exit 1; }
fi

if ! command -v cloudflared > /dev/null; then
  echo "Installing cloudflared to ~/.local/bin..."
  mkdir -p "$HOME/.local/bin"
  case "$(uname -m)" in arm64 | aarch64) ARCH=arm64 ;; *) ARCH=amd64 ;; esac
  RELEASE=https://github.com/cloudflare/cloudflared/releases/latest/download
  if [ "$(uname -s)" = Darwin ]; then
    curl -fsSL "$RELEASE/cloudflared-darwin-$ARCH.tgz" | tar -xz -C "$HOME/.local/bin" cloudflared
  else
    curl -fsSL -o "$HOME/.local/bin/cloudflared" "$RELEASE/cloudflared-linux-$ARCH"
  fi
  chmod +x "$HOME/.local/bin/cloudflared"
  export PATH="$HOME/.local/bin:$PATH"
fi

if [ -f runtime/tunnel.pid ] && kill -0 "$(cat runtime/tunnel.pid)" 2> /dev/null; then
  kill "$(cat runtime/tunnel.pid)" || true
  sleep 1
fi
: > runtime/logs/tunnel.log
detached cloudflared tunnel --no-autoupdate --url "http://localhost:$PORT" >> runtime/logs/tunnel.log 2>&1 < /dev/null &
echo $! > runtime/tunnel.pid

URL=""
for _ in $(seq 1 60); do
  URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' runtime/logs/tunnel.log | head -1 || true)
  [ -n "$URL" ] && break
  sleep 0.5
done
[ -n "$URL" ] || { echo "Tunnel failed to start. See runtime/logs/tunnel.log"; exit 1; }

echo "$URL" > runtime/public-url.txt
echo
echo "  Send this to your friends:  $URL"
echo
echo "  Logs: runtime/logs/   Stop: npm run stop"
