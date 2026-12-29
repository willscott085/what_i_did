#!/bin/sh
# Usage: scripts/db-restore.sh <backup-file>   (reads DATABASE_URL)
# The target database must be empty. Nothing is dropped or overwritten.
set -eu
: "${DATABASE_URL:?is not set}"
case "$DATABASE_URL" in
  postgres://* | postgresql://*) ;;
  # Anything else would be echoed back in the client's error message.
  *) echo "DATABASE_URL must start with postgres:// or postgresql://" >&2; exit 1 ;;
esac

if [ $# -ne 1 ]; then
  echo "Usage: $0 <backup-file>" >&2
  exit 1
fi

pg_restore --no-owner --single-transaction --exit-on-error --dbname="$DATABASE_URL" "$1"
echo "Restored $1"
