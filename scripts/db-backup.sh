#!/bin/sh
# Usage: scripts/db-backup.sh [output-file]   (reads DATABASE_URL)
set -eu
umask 077
: "${DATABASE_URL:?is not set}"
case "$DATABASE_URL" in
  postgres://* | postgresql://*) ;;
  # Anything else would be echoed back in the client's error message.
  *) echo "DATABASE_URL must start with postgres:// or postgresql://" >&2; exit 1 ;;
esac

out="${1:-backups/whatidid-$(date -u +%Y%m%dT%H%M%SZ).dump}"
if [ -e "$out" ]; then
  echo "Refusing to overwrite $out" >&2
  exit 1
fi

mkdir -p "$(dirname "$out")"
trap 'rm -f "$out.partial"' EXIT
pg_dump --format=custom --no-owner --file="$out.partial" --dbname="$DATABASE_URL"
mv "$out.partial" "$out"
echo "Backup written to $out"
