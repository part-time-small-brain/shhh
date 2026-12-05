#!/bin/sh
set -e
for file in /run/secrets/*; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  value=$(cat "$file")
  if [ -n "$value" ]; then export "$name=$value"; fi
done
exec "$@"
