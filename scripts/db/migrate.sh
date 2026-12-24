#!/usr/bin/env bash
# Voert de migraties uit supabase/migrations uit die nog niet uitgevoerd zijn,
# in volgorde van bestandsnaam. Elke migratie in een eigen transactie.
# Welke al uitgevoerd zijn, staat in de tabel ppl_meta.migrations.
#
#   scripts/db/migrate.sh <database-url> [over te slaan bestanden, gescheiden door spaties]
#
# Gebruik dit enkel op de TESTdatabase. Voer in de echte database de
# migraties uit via de SQL Editor van Supabase, zoals in de README staat.
set -euo pipefail
URL="${1:?database-url ontbreekt}"
SKIP=" ${2:-} "
DIR="$(cd "$(dirname "$0")/../../supabase/migrations" && pwd)"

psql "$URL" -X -q -v ON_ERROR_STOP=1 -c "set client_min_messages = warning;" -c "
  create schema if not exists ppl_meta;
  revoke all on schema ppl_meta from public;
  create table if not exists ppl_meta.migrations (name text primary key, applied_at timestamptz not null default now());"

for f in $(ls "$DIR" | grep -E '\.sql$' | sort); do
  if [[ "$SKIP" == *" $f "* ]]; then
    echo "Overgeslagen: $f"
    continue
  fi
  done_already=$(psql "$URL" -X -tA -c "select 1 from ppl_meta.migrations where name = '$f'")
  if [ "$done_already" = "1" ]; then
    echo "Al uitgevoerd: $f"
    continue
  fi
  echo "Uitvoeren: $f"
  psql "$URL" -X -q -v ON_ERROR_STOP=1 --single-transaction \
  -c "set client_min_messages = warning;" \
    -f "$DIR/$f" \
    -c "insert into ppl_meta.migrations (name) values ('$f');"
done
