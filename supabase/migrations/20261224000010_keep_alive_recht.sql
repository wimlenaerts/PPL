-- =====================================================================
-- PPL-oefentool: leesrecht voor de geplande functie keep-alive
--
-- keep-alive (Netlify) leest om de 6 uur één rij uit public.subjects met
-- de service_role-sleutel, zodat Supabase het gratis project niet pauzeert.
-- In projecten waar Supabase nieuwe tabellen niet automatisch openzet voor
-- de API, had service_role daar geen leesrecht op ("permission denied").
-- Dit geeft enkel leesrecht op de vakken (geen geheime gegevens).
-- Mag op elk moment uitgevoerd worden, ook vóór migratie 0008 en 0009.
-- =====================================================================
grant usage on schema public to service_role;
grant select on public.subjects to service_role;
