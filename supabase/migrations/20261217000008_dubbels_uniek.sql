-- =====================================================================
-- PPL-oefentool: dubbels onmogelijk maken in de database zelf
--
-- VOER DIT PAS UIT nadat Beheer › Dubbels zoeken geen echte dubbels meer
-- toont. Staan er nog dubbels in, dan stopt dit script met een melding
-- en verandert er niets.
-- =====================================================================

do $$
declare v_n int;
begin
  -- vingerafdruk van elke vraag opnieuw berekenen (voor de zekerheid)
  update public.questions q
     set fingerprint = public._fingerprint(q.text,
           array(select o.text from public.question_options o where o.question_id = q.id))
   where q.fingerprint is distinct from public._fingerprint(q.text,
           array(select o.text from public.question_options o where o.question_id = q.id));

  select count(*) into v_n from (
    select 1 from public.questions group by subject_id, fingerprint having count(*) > 1
  ) d;
  if v_n > 0 then
    raise exception 'Er zijn nog % groepen dubbele vragen. Voeg ze eerst samen via Beheer › Dubbels zoeken en voer dit script daarna opnieuw uit.', v_n;
  end if;
end $$;
-- de herberekening hierboven eerst volledig afwerken
set constraints all immediate;

-- (geen NOT NULL: bij een nieuwe vraag vult de trigger de vingerafdruk pas
-- in aan het einde van de transactie, als de opties er ook zijn)
create unique index if not exists questions_subject_fingerprint_key on public.questions (subject_id, fingerprint);

-- Duidelijke melding in plaats van een technische fout bij een botsing
create or replace function public._refresh_fingerprint()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_qid     uuid;
  v_text    text;
  v_subject uuid;
  v_fp      text;
begin
  if tg_table_name = 'questions' then
    v_qid := new.id;
  elsif tg_op = 'DELETE' then
    v_qid := old.question_id;
  else
    v_qid := new.question_id;
  end if;
  select q.text, q.subject_id into v_text, v_subject from public.questions q where q.id = v_qid;
  if not found then
    return null;
  end if;
  v_fp := public._fingerprint(v_text,
            array(select o.text from public.question_options o where o.question_id = v_qid));
  if exists (select 1 from public.questions
              where subject_id = v_subject and fingerprint = v_fp and id <> v_qid) then
    raise exception 'Deze vraag bestaat al in dit vak (zelfde vraag en antwoordmogelijkheden).' using errcode = '23505';
  end if;
  update public.questions set fingerprint = v_fp
   where id = v_qid and fingerprint is distinct from v_fp;
  return null;
end $$;

revoke execute on function public._refresh_fingerprint() from public, anon, authenticated;
