-- Na het terugzetten: afgeleide kolommen opnieuw berekenen. Bij het laden
-- staan de triggers uit, en een back-up van een oudere versie heeft deze
-- kolommen nog niet. Enkel de kolommen die in deze database bestaan.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'questions' and column_name = 'fingerprint') then
    update public.questions q
       set fingerprint = public._fingerprint(q.text, array(select o.text from public.question_options o where o.question_id = q.id))
     where fingerprint is null;
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'questions' and column_name = 'match_key') then
    update public.questions q
       set match_key = public._match_key(q.text, array(select o.text from public.question_options o where o.question_id = q.id))
     where match_key is null;
  end if;
end $$;
set constraints all immediate;
