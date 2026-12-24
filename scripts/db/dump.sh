#!/usr/bin/env bash
# Back-up van de database: alle gegevens van de app (schema public) en de
# gebruikersaccounts (auth.users en auth.identities).
#
#   scripts/db/dump.sh <database-url> <map>
#
# Schrijft in <map>:
#   schema.sql   structuur van de app-tabellen (ter referentie)
#   public.sql   alle gegevens van de app: vragen, antwoorden, resultaten, ...
#   auth.sql     gebruikersaccounts
#   tellingen.txt aantal rijen per tabel
# De afbeeldingen zelf staan niet in de database (wel hun bestandsnamen).
set -euo pipefail
URL="${1:?database-url ontbreekt}"
OUT="${2:?map ontbreekt}"
mkdir -p "$OUT"

pg_dump "$URL" --schema=public --schema-only --no-owner --no-privileges --file="$OUT/schema.sql"
pg_dump "$URL" --schema=public --data-only --no-owner --no-privileges --file="$OUT/public.sql"
pg_dump "$URL" --data-only --no-owner --no-privileges \
  --table=auth.users --table=auth.identities --file="$OUT/auth.sql"

psql "$URL" -X -q -v ON_ERROR_STOP=1 -f "$(dirname "$0")/counts.sql" > "$OUT/tellingen.txt"
echo "Back-up geschreven naar $OUT"
cat "$OUT/tellingen.txt"
