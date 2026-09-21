#!/usr/bin/env bash
# Stops the background game and tunnel started by `npm run share`.
cd "$(dirname "$0")/.."
for name in tunnel supervisor; do
  pidfile="runtime/$name.pid"
  if [ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2> /dev/null; then
    kill "$(cat "$pidfile")" && echo "Stopped $name."
  fi
  rm -f "$pidfile"
done
rm -f runtime/public-url.txt
