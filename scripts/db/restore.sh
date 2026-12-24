#!/usr/bin/env bash
# Zet een back-up van scripts/db/dump.sh terug in een database.
#
#   scripts/db/restore.sh <database-url> <map>
#
# LET OP: dit WIST eerst alle gegevens van de app en alle gebruikersaccounts
# in die database en zet dan de back-up terug, in één transactie: lukt één
# stap niet, dan blijft de database zoals ze was.
# De structuur (tabellen, functies) moet al bestaan en minstens even nieuw
# zijn als die van de back-up.
set -euo pipefail
URL="${1:?database-url ontbreekt}"
DIR="${2:?map ontbreekt}"
for f in public.sql auth.sql; do
  [ -s "$DIR/$f" ] || { echo "Bestand $DIR/$f ontbreekt"; exit 1; }
done

psql "$URL" -X -q -o /dev/null -v ON_ERROR_STOP=1 --single-transaction \
  -c "set client_min_messages = warning;" \
  -c "do \$\$ declare v text; begin
        select string_agg(format('%I.%I', schemaname, tablename), ', ') into v
          from pg_tables where schemaname = 'public';
        if v is not null then execute 'truncate ' || v || ' cascade'; end if;
      end \$\$;" \
  -c "delete from auth.identities; delete from auth.users;" \
  -c "set session_replication_role = replica;" \
  -f "$DIR/auth.sql" \
  -f "$DIR/public.sql" \
  -c "set session_replication_role = origin;" \
  -f "$(dirname "$0")/after-restore.sql"

echo "Teruggezet. Tellingen nu:"
psql "$URL" -X -q -v ON_ERROR_STOP=1 -f "$(dirname "$0")/counts.sql"
