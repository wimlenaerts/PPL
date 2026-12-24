-- Aantal rijen per tabel van de app, plus het aantal gebruikers.
-- Bevat geen inhoud, enkel aantallen.
\pset tuples_only on
\pset format unaligned
\pset fieldsep ' '
select 'auth.users', count(*) from auth.users;
select format('select %L, count(*) from %I.%I', schemaname || '.' || tablename, schemaname, tablename)
  from pg_tables where schemaname = 'public' order by tablename
\gexec
