#!/usr/bin/env bash
# Start een lokale PostgreSQL 16 voor de databasetests (zonder Docker).
# Gebruik: npm run db:local   -> daarna: npm run test:db
set -euo pipefail
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="${PGDATA_DIR:-$(pwd)/.tmp/pgdata}"
PORT="${PGPORT_TEST:-54329}"
RUN=()
mkdir -p "$DATA"
if [ "$(id -u)" = "0" ]; then
  # initdb weigert als root te draaien: gebruik de systeemgebruiker postgres
  RUN=(runuser -u postgres --)
  chown -R postgres "$DATA"
fi
if [ ! -f "$DATA/PG_VERSION" ]; then
  "${RUN[@]}" "$PGBIN/initdb" -D "$DATA" -U postgres --auth=trust --encoding=UTF8 --locale=C.UTF-8 >/dev/null
fi
if ! "${RUN[@]}" "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  "${RUN[@]}" "$PGBIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp" -l "$DATA/pg.log" start >/dev/null
fi
echo "PostgreSQL draait op poort $PORT (TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:$PORT/postgres)"
