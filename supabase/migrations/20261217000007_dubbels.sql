-- =====================================================================
-- PPL-oefentool: dubbels herkennen, zoeken en samenvoegen
--
-- Twee vragen zijn "dezelfde vraag" als ze in hetzelfde vak staan en
-- hun genormaliseerde vraagtekst en antwoordmogelijkheden (als verzameling)
-- gelijk zijn. Normaliseren: accenten weg, kleine letters, enkel a-z en
-- 0-9, één spatie; bij de vraagtekst valt ook een nummer vooraan weg
-- ("(nr.123)", "201 "). Dezelfde regel staat in shared/import/dedup.ts.
--
--  * questions.fingerprint: SHA-256 van die genormaliseerde inhoud,
--    automatisch bijgehouden (ook bij wijzigingen in Beheer › Vragen).
--  * de import gebruikt de vingerafdruk om bestaande vragen te herkennen.
--  * admin_merge_questions voegt dubbels samen: antwoordgeschiedenis,
--    statistieken, vlaggen, notities en meldingen gaan naar de vraag die
--    blijft, en de verwijderde vraag wordt volledig bewaard in
--    question_merge_log (back-up).
--  * subject_question_counts: aantal vragen per vak voor het dashboard.
--
-- De UNIEKE beperking op (vak, vingerafdruk) staat in migratie 0008.
-- Voer die pas uit nadat Beheer › Dubbels zoeken geen dubbels meer toont.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Normalisatie en vingerafdruk
-- ---------------------------------------------------------------------
create or replace function public._fp_norm(p text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(
           lower(regexp_replace(normalize(coalesce(p, ''), NFKD), '[\u0300-\u036f]', '', 'g')),
           '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function public._fp_qnorm(p text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(public._fp_norm(p), '^((nr|nummer|vraag) ?)?[0-9]+ ', '');
$$;

create or replace function public._fingerprint(p_text text, p_options text[])
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(array_to_string(
    array[public._fp_qnorm(p_text)] ||
    array(select public._fp_norm(o) from unnest(coalesce(p_options, '{}')) o
          order by public._fp_norm(o) collate "C"),
    E'\n'), 'UTF8')), 'hex');
$$;

alter table public.questions add column if not exists fingerprint text
  check (fingerprint ~ '^[0-9a-f]{64}$');

create index if not exists questions_fingerprint_idx on public.questions (subject_id, fingerprint);

-- vingerafdruk van de bestaande vragen invullen, zonder hun wijzigingsdatum aan te passen
alter table public.questions disable trigger questions_touch;
update public.questions q
   set fingerprint = public._fingerprint(q.text,
         array(select o.text from public.question_options o where o.question_id = q.id))
 where q.fingerprint is null;
-- de uitgestelde controles van die update nu al afwerken: anders weigert
-- PostgreSQL verderop in dit script de tabel te wijzigen ("pending trigger events")
set constraints all immediate;
alter table public.questions enable trigger questions_touch;

-- Vingerafdruk bijhouden. Uitgesteld tot het einde van de transactie,
-- zodat vraag en opties eerst samen kunnen worden opgeslagen.
create or replace function public._refresh_fingerprint()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_qid  uuid;
  v_text text;
  v_fp   text;
begin
  if tg_table_name = 'questions' then
    v_qid := new.id;
  elsif tg_op = 'DELETE' then
    v_qid := old.question_id;
  else
    v_qid := new.question_id;
  end if;
  select q.text into v_text from public.questions q where q.id = v_qid;
  if not found then
    return null;
  end if;
  v_fp := public._fingerprint(v_text,
            array(select o.text from public.question_options o where o.question_id = v_qid));
  update public.questions set fingerprint = v_fp
   where id = v_qid and fingerprint is distinct from v_fp;
  return null;
end $$;

drop trigger if exists questions_fingerprint on public.questions;
create constraint trigger questions_fingerprint
  after insert or update of text on public.questions
  deferrable initially deferred
  for each row execute function public._refresh_fingerprint();
drop trigger if exists question_options_fingerprint on public.question_options;
create constraint trigger question_options_fingerprint
  after insert or update or delete on public.question_options
  deferrable initially deferred
  for each row execute function public._refresh_fingerprint();

-- ---------------------------------------------------------------------
-- Bestaande vragen herkennen bij een import (nu op vingerafdruk)
-- items: [{text, options:[text]}] -> [{index, question_id|null}]
-- ---------------------------------------------------------------------
create or replace function public.admin_check_duplicates(p_subject uuid, p_items jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 3000 then
    raise exception 'Ongeldige invoer' using errcode = '22023';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'index', t.ord - 1,
             'question_id', (select q.id from public.questions q
                             where q.subject_id = p_subject and q.fingerprint = h.fp
                             order by q.created_at limit 1))
           order by t.ord), '[]'::jsonb)
    from jsonb_array_elements(p_items) with ordinality t(item, ord)
    cross join lateral (
      select public._fingerprint(
               t.item ->> 'text',
               coalesce(array(select jsonb_array_elements_text(t.item -> 'options')), '{}')) as fp
    ) h
  );
end $$;

-- ---------------------------------------------------------------------
-- Rijen uit Excel toevoegen of bijwerken: zoals in 0006, maar met de
-- vingerafdruk (bestaat al / zou samenvallen met een andere vraag).
-- ---------------------------------------------------------------------
create or replace function public.admin_import_rows(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid      uuid := public._require_admin();
  v_subject  uuid;
  v_batch    uuid;
  v_item     jsonb;
  v_ord      bigint;
  v_qid      uuid;
  v_q        public.questions;
  v_texts    text[];
  v_n        int;
  v_ci       int;
  v_status   public.question_status;
  v_conf     boolean;
  v_expl     text;
  v_text     text;
  v_imgs     text[];
  v_old_opts jsonb;
  v_old_key  public.question_keys;
  v_old_imgs text[];
  v_opts     jsonb;
  v_used     uuid[];
  v_match    uuid;
  v_opt      uuid;
  v_results  jsonb := '[]'::jsonb;
  v_removed  jsonb := '[]'::jsonb;
  v_hash     text;
  v_fp       text;
  i          int;
begin
  begin
    v_subject := (p ->> 'subject_id')::uuid;
    v_batch   := nullif(p ->> 'batch_id', '')::uuid;
  exception when others then
    raise exception 'Ongeldige invoer' using errcode = '22023';
  end;
  if v_subject is null or not exists (select 1 from public.subjects where id = v_subject) then
    raise exception 'Ongeldig vak' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') > 3000 then
    raise exception 'Ongeldige lijst met vragen' using errcode = '22023';
  end if;

  for v_item, v_ord in select * from jsonb_array_elements(p -> 'items') with ordinality loop
    begin
      v_qid  := (v_item ->> 'id')::uuid;
      v_text := btrim(coalesce(v_item ->> 'text', ''));
      select coalesce(array_agg(btrim(x) order by o), '{}') into v_texts
        from jsonb_array_elements_text(coalesce(v_item -> 'options', '[]'::jsonb)) with ordinality t(x, o);
      select coalesce(array_agg(x order by o), '{}') into v_imgs
        from jsonb_array_elements_text(coalesce(v_item -> 'images', '[]'::jsonb)) with ordinality t(x, o);
      v_n    := cardinality(v_texts);
      v_ci   := nullif(v_item ->> 'correct_index', '')::int;
      v_conf := coalesce((v_item ->> 'answer_confirmed')::boolean, true);
      v_expl := nullif(left(btrim(coalesce(v_item ->> 'explanation', '')), 5000), '');

      if v_qid is null or v_text = '' or char_length(v_text) > 5000 or v_n > 5
         or exists (select 1 from unnest(v_texts) x where char_length(x) = 0 or char_length(x) > 2000)
         or (v_ci is not null and (v_ci < 0 or v_ci >= v_n))
         or cardinality(v_imgs) > 10
         or exists (select 1 from unnest(v_imgs) x where x not like v_qid::text || '/%') then
        raise exception 'Ongeldige rij' using errcode = '22023';
      end if;

      v_status := case
        when coalesce(v_item ->> 'status', 'actief') = 'inactief' then 'inactief'
        when v_ci is not null and v_n >= 2 then 'actief'
        else 'onvolledig' end;

      select * into v_q from public.questions where id = v_qid;

      if v_q.id is null then
        -- NIEUWE vraag
        v_hash := public._content_hash(v_text, v_texts);
        v_fp   := public._fingerprint(v_text, v_texts);
        select id into v_match from public.questions
         where subject_id = v_subject and (fingerprint = v_fp or content_hash = v_hash)
         order by created_at limit 1;
        if v_match is not null then
          v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'bestaat_al', 'question_id', v_match);
          v_match := null;
          continue;
        end if;
        insert into public.questions (id, subject_id, text, status, answer_confirmed, content_hash, fingerprint, import_batch_id)
        values (v_qid, v_subject, v_text, v_status, v_conf, v_hash, v_fp, v_batch);
        v_match := null;
        for i in 1 .. v_n loop
          insert into public.question_options (question_id, text, position)
          values (v_qid, v_texts[i], i - 1) returning id into v_opt;
          if v_ci = i - 1 then v_match := v_opt; end if;
        end loop;
        insert into public.question_keys (question_id, correct_option_id, explanation)
        values (v_qid, v_match, v_expl);
        v_match := null;
        for i in 1 .. cardinality(v_imgs) loop
          insert into public.question_images (question_id, storage_path, sort_order) values (v_qid, v_imgs[i], i - 1);
        end loop;
        v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'toegevoegd', 'question_id', v_qid, 'status', v_status);
        continue;
      end if;

      -- BESTAANDE vraag bijwerken
      if v_q.subject_id <> v_subject then
        raise exception 'Deze vraag hoort bij een ander vak' using errcode = '22023';
      end if;
      select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text) order by o.position), '[]'::jsonb)
        into v_old_opts from public.question_options o where o.question_id = v_qid;
      select * into v_old_key from public.question_keys where question_id = v_qid;
      select coalesce(array_agg(storage_path order by sort_order), '{}') into v_old_imgs
        from public.question_images where question_id = v_qid;

      -- ongewijzigd?
      if v_q.text = v_text and v_q.status = v_status and v_q.answer_confirmed = v_conf
         and (select coalesce(array_agg(x ->> 'text' order by o), '{}') from jsonb_array_elements(v_old_opts) with ordinality t(x, o)) = v_texts
         and v_old_key.explanation is not distinct from v_expl
         and (v_old_key.correct_option_id is null and v_ci is null
              or v_old_key.correct_option_id::text = (v_old_opts -> v_ci ->> 'id'))
         and v_old_imgs = v_imgs then
        v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'ongewijzigd', 'question_id', v_qid);
        continue;
      end if;

      -- zou de vraag na het bijwerken samenvallen met een ANDERE vraag?
      v_fp := public._fingerprint(v_text, v_texts);
      if exists (select 1 from public.questions
                  where subject_id = v_subject and fingerprint = v_fp and id <> v_qid) then
        raise exception 'Na deze wijziging is dit dezelfde vraag als een andere vraag in dit vak' using errcode = '23505';
      end if;

      -- opties koppelen: eerst identieke tekst, dan dezelfde positie
      v_used := '{}';
      v_opts := '[]'::jsonb;
      for i in 1 .. v_n loop
        select (x ->> 'id')::uuid into v_match from jsonb_array_elements(v_old_opts) x
         where lower(x ->> 'text') = lower(v_texts[i]) and not ((x ->> 'id')::uuid = any (v_used)) limit 1;
        if v_match is null and (v_old_opts -> (i - 1)) is not null then
          v_match := (v_old_opts -> (i - 1) ->> 'id')::uuid;
          if v_match = any (v_used)
             or exists (select 1 from unnest(v_texts) t where lower(t) = lower(v_old_opts -> (i - 1) ->> 'text')) then
            v_match := null; -- die optie wordt elders hergebruikt
          end if;
        end if;
        if v_match is not null then v_used := v_used || v_match; end if;
        v_opts := v_opts || jsonb_build_array(jsonb_build_object('id', v_match, 'text', v_texts[i]));
        v_match := null;
      end loop;

      perform public.admin_save_question(jsonb_build_object(
        'id', v_qid, 'subject_id', v_subject, 'section_id', v_q.section_id, 'topic', v_q.topic,
        'text', v_text, 'status', v_status, 'answer_confirmed', v_conf,
        'explanation', v_expl, 'correct_index', v_ci, 'options', v_opts));

      update public.questions set fingerprint = v_fp where id = v_qid and fingerprint is distinct from v_fp;

      -- afbeeldingen: de lijst in Excel is de waarheid
      v_removed := v_removed || coalesce((select jsonb_agg(x) from unnest(v_old_imgs) x where not (x = any (v_imgs))), '[]'::jsonb);
      delete from public.question_images where question_id = v_qid and not (storage_path = any (v_imgs));
      for i in 1 .. cardinality(v_imgs) loop
        insert into public.question_images (question_id, storage_path, sort_order) values (v_qid, v_imgs[i], i - 1)
        on conflict (storage_path) do update set sort_order = excluded.sort_order
          where public.question_images.question_id = v_qid;
      end loop;
      v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'bijgewerkt', 'question_id', v_qid, 'status', v_status);
    exception when others then
      v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'fout', 'message', left(sqlerrm, 300));
    end;
  end loop;

  if v_batch is not null then
    update public.import_batches
       set status = 'bevestigd', committed_at = now(),
           report = report || jsonb_build_object('commit', v_results)
     where id = v_batch;
  end if;
  return jsonb_build_object('results', v_results, 'removed_images', v_removed);
end $$;

-- ---------------------------------------------------------------------
-- Back-up van samengevoegde (verwijderde) vragen. Enkel admin leest.
-- ---------------------------------------------------------------------
create table if not exists public.question_merge_log (
  id         uuid primary key default gen_random_uuid(),
  merged_at  timestamptz not null default now(),
  merged_by  uuid references public.profiles (id) on delete set null,
  keep_id    uuid not null,
  removed_id uuid not null,
  -- de volledige verwijderde vraag (tekst, opties, juist antwoord, uitleg, afbeeldingen)
  removed    jsonb not null,
  -- wat er werd overgezet (aantallen)
  moved      jsonb not null default '{}'::jsonb
);
create index if not exists question_merge_log_keep_idx on public.question_merge_log (keep_id);
revoke all on public.question_merge_log from anon, authenticated;
grant select on public.question_merge_log to authenticated; -- RLS: enkel admin
alter table public.question_merge_log enable row level security;
drop policy if exists merge_log_admin_select on public.question_merge_log;
create policy merge_log_admin_select on public.question_merge_log for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- Alle vragen met de gegevens die nodig zijn om dubbels te zoeken
-- (de vergelijking zelf gebeurt in shared/import/dedup.ts).
-- ---------------------------------------------------------------------
create or replace function public.admin_duplicate_candidates()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', q.id, 'subject_id', q.subject_id, 'text', q.text, 'status', q.status,
      'answer_confirmed', q.answer_confirmed, 'created_at', q.created_at, 'fingerprint', q.fingerprint,
      'options', (select coalesce(jsonb_agg(o.text order by o.position), '[]'::jsonb)
                    from public.question_options o where o.question_id = q.id),
      'correct_index', (select o.position from public.question_keys k
                          join public.question_options o on o.id = k.correct_option_id
                         where k.question_id = q.id),
      'explanation', (select k.explanation from public.question_keys k where k.question_id = q.id),
      'images', (select count(*) from public.question_images i where i.question_id = q.id),
      'usage', (select count(*) from public.attempt_answers a where a.question_id = q.id)
    ) order by q.created_at)
    from public.questions q), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Dubbels samenvoegen: p_remove gaat op in p_keep.
--  * ontbrekende informatie (juist antwoord, uitleg, afbeeldingen) van
--    een dubbel vult de vraag die blijft aan, maar overschrijft niets;
--  * antwoordgeschiedenis, statistieken, vlaggen, notities en meldingen
--    van gebruikers gaan naar de vraag die blijft;
--  * de dubbel wordt bewaard in question_merge_log en dan verwijderd.
-- Alles in één transactie: lukt één stap niet, dan verandert er niets.
-- ---------------------------------------------------------------------
create or replace function public.admin_merge_questions(p_keep uuid, p_remove uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_admin();
  v_keep    public.questions;
  v_r       public.questions;
  v_rid     uuid;
  v_map     jsonb;        -- optie-id dubbel -> optie-id blijvende vraag
  v_kkey    public.question_keys;
  v_rkey    public.question_keys;
  v_target  uuid;
  v_n_opts  int;
  v_aq      int;
  v_ans     int;
  v_stats   int;
  v_total   jsonb := '[]'::jsonb;
begin
  if p_keep is null or p_remove is null or cardinality(p_remove) = 0 or cardinality(p_remove) > 50
     or p_keep = any (p_remove) then
    raise exception 'Ongeldige keuze om samen te voegen' using errcode = '22023';
  end if;
  select * into v_keep from public.questions where id = p_keep for update;
  if v_keep.id is null then
    raise exception 'Vraag niet gevonden' using errcode = 'P0002';
  end if;

  foreach v_rid in array (select array_agg(distinct x) from unnest(p_remove) x) loop
    select * into v_r from public.questions where id = v_rid for update;
    if v_r.id is null then
      raise exception 'Vraag niet gevonden' using errcode = 'P0002';
    end if;
    if v_r.subject_id <> v_keep.subject_id then
      raise exception 'Alleen vragen van hetzelfde vak kunnen samengevoegd worden' using errcode = '22023';
    end if;

    -- back-up van de dubbel
    insert into public.question_merge_log (merged_by, keep_id, removed_id, removed)
    values (v_uid, p_keep, v_rid, public.admin_get_question(v_rid));

    -- opties koppelen op genormaliseerde tekst
    select coalesce(jsonb_object_agg(ro.id::text, ko.id), '{}'::jsonb) into v_map
      from public.question_options ro
      join lateral (select k.id from public.question_options k
                     where k.question_id = p_keep and public._fp_norm(k.text) = public._fp_norm(ro.text)
                     order by k.position limit 1) ko on true
     where ro.question_id = v_rid;

    -- ontbrekende informatie aanvullen
    select * into v_kkey from public.question_keys where question_id = p_keep;
    select * into v_rkey from public.question_keys where question_id = v_rid;
    if v_kkey.question_id is null then
      insert into public.question_keys (question_id) values (p_keep) returning * into v_kkey;
    end if;
    v_target := (v_map ->> v_rkey.correct_option_id::text)::uuid;
    if v_kkey.correct_option_id is null and v_target is not null then
      update public.question_keys set correct_option_id = v_target where question_id = p_keep;
      update public.questions set answer_confirmed = v_r.answer_confirmed where id = p_keep;
      v_kkey.correct_option_id := v_target;
    elsif v_kkey.correct_option_id is not null and v_kkey.correct_option_id = v_target
          and v_r.answer_confirmed and not v_keep.answer_confirmed then
      update public.questions set answer_confirmed = true where id = p_keep;
    end if;
    if v_kkey.explanation is null and v_rkey.explanation is not null then
      update public.question_keys set explanation = v_rkey.explanation where question_id = p_keep;
      v_kkey.explanation := v_rkey.explanation;
    end if;
    if not exists (select 1 from public.question_images where question_id = p_keep) then
      update public.question_images set question_id = p_keep where question_id = v_rid;
    end if;
    select count(*) into v_n_opts from public.question_options where question_id = p_keep;
    if v_keep.status <> 'actief' and v_r.status = 'actief'
       and v_kkey.correct_option_id is not null and v_n_opts >= 2 then
      update public.questions set status = 'actief' where id = p_keep;
      v_keep.status := 'actief';
    elsif v_keep.status = 'onvolledig' and v_kkey.correct_option_id is not null and v_n_opts >= 2 then
      update public.questions set status = 'actief' where id = p_keep;
      v_keep.status := 'actief';
    end if;

    -- testen en flashcards: vraag in de poging vervangen door de blijvende vraag
    -- (staan beide in dezelfde poging, dan vervalt de dubbel in die poging)
    delete from public.attempt_questions aq
     where aq.question_id = v_rid
       and exists (select 1 from public.attempt_questions x where x.attempt_id = aq.attempt_id and x.question_id = p_keep);
    insert into public.attempt_questions (attempt_id, question_id, position, option_order, marked, done)
    select aq.attempt_id, p_keep, aq.position,
           array(select ko.id from (
                   select (v_map ->> o::text)::uuid as id, ord from unnest(aq.option_order) with ordinality t(o, ord)
                 ) ko where ko.id is not null order by ko.ord)
           || array(select k.id from public.question_options k
                     where k.question_id = p_keep
                       and not exists (select 1 from unnest(aq.option_order) o where (v_map ->> o::text)::uuid = k.id)
                     order by k.position),
           aq.marked, aq.done
      from public.attempt_questions aq where aq.question_id = v_rid;
    get diagnostics v_aq = row_count;
    update public.attempt_answers
       set question_id = p_keep,
           selected_option_id = (v_map ->> selected_option_id::text)::uuid
     where question_id = v_rid;
    get diagnostics v_ans = row_count;
    delete from public.attempt_questions where question_id = v_rid;

    -- statistieken optellen
    insert into public.question_stats as s (user_id, question_id, times_correct, times_wrong, correct_streak, fc_known, fc_unknown, last_seen)
    select user_id, p_keep, times_correct, times_wrong, correct_streak, fc_known, fc_unknown, last_seen
      from public.question_stats where question_id = v_rid
    on conflict (user_id, question_id) do update
       set times_correct  = s.times_correct + excluded.times_correct,
           times_wrong    = s.times_wrong + excluded.times_wrong,
           correct_streak = greatest(s.correct_streak, excluded.correct_streak),
           fc_known       = s.fc_known + excluded.fc_known,
           fc_unknown     = s.fc_unknown + excluded.fc_unknown,
           last_seen      = greatest(s.last_seen, excluded.last_seen);
    get diagnostics v_stats = row_count;
    delete from public.question_stats where question_id = v_rid;

    -- vlaggen, notities, meldingen
    insert into public.flags (user_id, question_id, created_at)
    select user_id, p_keep, created_at from public.flags where question_id = v_rid
    on conflict (user_id, question_id) do nothing;
    delete from public.flags where question_id = v_rid;
    insert into public.notes as n (user_id, question_id, body, updated_at)
    select user_id, p_keep, body, updated_at from public.notes where question_id = v_rid
    on conflict (user_id, question_id) do update set body = left(n.body || E'\n\n' || excluded.body, 5000);
    delete from public.notes where question_id = v_rid;
    update public.question_reports set question_id = p_keep where question_id = v_rid;

    -- dubbel verwijderen (eerst de sleutel loskoppelen van de opties)
    update public.question_keys set correct_option_id = null where question_id = v_rid;
    delete from public.questions where id = v_rid;

    update public.question_merge_log
       set moved = jsonb_build_object('pogingen', v_aq, 'antwoorden', v_ans, 'statistieken', v_stats)
     where removed_id = v_rid and keep_id = p_keep;
    v_total := v_total || jsonb_build_object('removed_id', v_rid, 'pogingen', v_aq, 'antwoorden', v_ans, 'statistieken', v_stats);
  end loop;

  return jsonb_build_object('keep_id', p_keep, 'merged', v_total);
end $$;

-- ---------------------------------------------------------------------
-- Aantal vragen per vak (dashboard). Iedereen ziet het aantal actieve
-- vragen; een beheerder ziet ook inactief en onvolledig.
-- ---------------------------------------------------------------------
create or replace function public.subject_question_counts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid   uuid := public._require_active();
  v_admin boolean := public.is_admin();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'code', x.code, 'name', x.name, 'actief', x.actief,
             'onvolledig', case when v_admin then x.onvolledig end,
             'inactief', case when v_admin then x.inactief end)
           order by x.sort_order, x.code)
    from (
      select s.id, s.code, s.name, s.sort_order,
             count(q.id) filter (where q.status = 'actief') as actief,
             count(q.id) filter (where q.status = 'onvolledig') as onvolledig,
             count(q.id) filter (where q.status = 'inactief') as inactief
        from public.subjects s
        left join public.questions q on q.subject_id = s.id
       where s.active
       group by s.id
    ) x), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Rechten
-- ---------------------------------------------------------------------
revoke execute on function public._fp_norm(text), public._fp_qnorm(text), public._fingerprint(text, text[]),
  public._refresh_fingerprint(), public.admin_check_duplicates(uuid, jsonb), public.admin_import_rows(jsonb),
  public.admin_duplicate_candidates(), public.admin_merge_questions(uuid, uuid[]),
  public.subject_question_counts() from public, anon, authenticated;
grant execute on function public.admin_check_duplicates(uuid, jsonb), public.admin_import_rows(jsonb),
  public.admin_duplicate_candidates(), public.admin_merge_questions(uuid, uuid[]),
  public.subject_question_counts() to authenticated;
