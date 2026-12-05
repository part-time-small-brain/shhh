#!/bin/sh
set -e
for file in /run/secrets/*; do
  [ -f "$file" ] || continue
  name=$(basename "$file")
  value=$(cat "$file")
  [ -n "$value" ] && export "$name=$value"
done
exec "$@"
