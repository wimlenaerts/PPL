-- =====================================================================
-- Fase 2: importeren zonder iets kwijt te raken
--  * de browser leest Excel en zip zelf (ook grote bestanden), berekent
--    wat er moet gebeuren en stuurt per vak één lijst wijzigingen
--  * admin_import_apply voert die lijst uit in één transactie: lukt één
--    rij niet, dan verandert er niets
--  * per gewijzigde vraag wordt de toestand vóór de import bewaard
--    (import_changes), zodat de laatste import terug te draaien is
--  * tabellen met antwoorden, scores en gebruikers worden nooit
--    aangeraakt; de functie telt ze vóór en na en stopt als iets verschilt
-- Alles vult aan: geen kolommen of tabellen verwijderd of hernoemd.
-- =====================================================================

-- afbeeldingen: oorspronkelijke bestandsnaam en vingerafdruk van de inhoud
alter table public.question_images
  add column if not exists file_name text check (file_name ~ '^[A-Za-z0-9._-]{1,100}$'),
  add column if not exists content_sha256 text check (content_sha256 ~ '^[0-9a-f]{64}$');

-- extra uitleg die de beheerder zelf overnam uit een notitie: een import
-- overschrijft die niet (tenzij uitdrukkelijk gekozen)
alter table public.question_keys
  add column if not exists extra_locked boolean not null default false;

alter table public.import_batches
  add column if not exists undone_at timestamptz;

create table if not exists public.import_changes (
  id          bigserial primary key,
  batch_id    uuid not null references public.import_batches (id) on delete cascade,
  question_id uuid not null,
  kind        text not null check (kind in ('insert', 'update')),
  before      jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists import_changes_batch_idx on public.import_changes (batch_id);
alter table public.import_changes enable row level security;
drop policy if exists import_changes_admin_select on public.import_changes;
create policy import_changes_admin_select on public.import_changes for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- Tellingen van alles wat een import NIET mag raken
-- ---------------------------------------------------------------------
create or replace function public._result_counts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  v := jsonb_build_object(
    'gebruikers',            (select count(*) from public.profiles),
    'sessies',               (select count(*) from public.attempts),
    'vragen_in_sessies',     (select count(*) from public.attempt_questions),
    'antwoorden',            (select count(*) from public.attempt_answers),
    'antwoorden_met_keuze',  (select count(*) from public.attempt_answers where selected_option_id is not null),
    'statistieken',          (select count(*) from public.question_stats),
    'vlaggen',               (select count(*) from public.flags),
    'notities',              (select count(*) from public.notes),
    'meldingen',             (select count(*) from public.question_reports));
  return v;
end $$;

-- Toestand van een vraag, om een import terug te kunnen draaien.
create or replace function public._question_snapshot(p_qid uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'question', (select jsonb_build_object(
        'text', q.text, 'status', q.status, 'answer_confirmed', q.answer_confirmed,
        'content_hash', q.content_hash, 'topic', q.topic, 'question_code', q.question_code,
        'source', q.source, 'source_detail', q.source_detail, 'fixed_order', q.fixed_order,
        'added_on', q.added_on)
      from public.questions q where q.id = p_qid),
    'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text, 'position', o.position)
                  order by o.position), '[]'::jsonb)
                from public.question_options o where o.question_id = p_qid),
    'key', (select jsonb_build_object('correct_option_id', k.correct_option_id, 'explanation', k.explanation,
                     'extra_explanation', k.extra_explanation, 'extra_locked', k.extra_locked)
            from public.question_keys k where k.question_id = p_qid),
    'images', (select coalesce(jsonb_agg(jsonb_build_object('storage_path', i.storage_path, 'sort_order', i.sort_order,
                  'file_name', i.file_name, 'content_sha256', i.content_sha256) order by i.sort_order), '[]'::jsonb)
               from public.question_images i where i.question_id = p_qid));
$$;

-- ---------------------------------------------------------------------
-- Alle vragen van een vak, zoals de import ze nodig heeft
-- ---------------------------------------------------------------------
create or replace function public.admin_import_snapshot(p_subject uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return jsonb_build_object(
    'counts', public._result_counts(),
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', q.id, 'subject_id', q.subject_id, 'text', q.text, 'status', q.status,
      'answer_confirmed', q.answer_confirmed, 'match_key', q.match_key, 'updated_at', q.updated_at,
      'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text) order by o.position), '[]'::jsonb)
                  from public.question_options o where o.question_id = q.id),
      'correct_option_id', k.correct_option_id,
      'explanation', k.explanation,
      'extra_locked', coalesce(k.extra_locked, false),
      'meta', jsonb_build_object('question_code', q.question_code, 'topic', q.topic, 'source', q.source,
                'source_detail', q.source_detail, 'extra_explanation', k.extra_explanation,
                'fixed_order', q.fixed_order, 'added_on', q.added_on),
      'images', (select coalesce(jsonb_agg(jsonb_build_object(
                    'name', coalesce(i.file_name, split_part(i.storage_path, '/', 2)),
                    'path', i.storage_path, 'sha256', i.content_sha256) order by i.sort_order), '[]'::jsonb)
                 from public.question_images i where i.question_id = q.id))
      order by q.created_at)
      from public.questions q
      left join public.question_keys k on k.question_id = q.id
      where q.subject_id = p_subject), '[]'::jsonb),
    'last_batch', (select jsonb_build_object('id', b.id, 'file_name', b.file_name, 'committed_at', b.committed_at,
                     'report', b.report -> 'summary')
                   from public.import_batches b
                   where b.subject_id = p_subject and b.status = 'bevestigd' and b.undone_at is null
                   order by b.committed_at desc nulls last limit 1));
end $$;

-- afbeeldingenlijst van een vraag vervangen
create or replace function public._set_question_images(p_qid uuid, p_imgs jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_img jsonb;
  v_ord bigint;
  v_paths text[];
begin
  if jsonb_typeof(p_imgs) <> 'array' or jsonb_array_length(p_imgs) > 10 then
    raise exception 'Ongeldige afbeeldingen' using errcode = '22023';
  end if;
  select coalesce(array_agg(x ->> 'storage_path'), '{}') into v_paths from jsonb_array_elements(p_imgs) x;
  if exists (select 1 from unnest(v_paths) x where x is null or x not like p_qid::text || '/%') then
    raise exception 'Ongeldig pad voor een afbeelding' using errcode = '22023';
  end if;
  delete from public.question_images where question_id = p_qid and not (storage_path = any (v_paths));
  for v_img, v_ord in select * from jsonb_array_elements(p_imgs) with ordinality loop
    insert into public.question_images (question_id, storage_path, sort_order, file_name, content_sha256)
    values (p_qid, v_img ->> 'storage_path', v_ord - 1, nullif(v_img ->> 'file_name', ''), nullif(v_img ->> 'sha256', ''))
    on conflict (storage_path) do update
      set sort_order = excluded.sort_order,
          file_name = coalesce(excluded.file_name, public.question_images.file_name),
          content_sha256 = coalesce(excluded.content_sha256, public.question_images.content_sha256)
      where public.question_images.question_id = p_qid;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Import uitvoeren: één vak, alles of niets
-- p = {subject_id, file_name, summary, ops:[...]}
--   insert: {op, row, id, text, options[], correct_index, answer_confirmed,
--            explanation, status, meta{}, images[{storage_path,file_name,sha256}]}
--   update: {op, row, id, text?, options?[{id|null,text}], correct_option_id?,
--            correct_index?, answer_confirmed?, explanation?, status?, meta?, images?}
-- ---------------------------------------------------------------------
create or replace function public.admin_import_apply(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_admin();
  v_subject uuid;
  v_batch   uuid;
  v_before  jsonb;
  v_after   jsonb;
  v_op      jsonb;
  v_row     int;
  v_qid     uuid;
  v_q       public.questions;
  v_texts   text[];
  v_n       int;
  v_ci      int;
  v_opt     uuid;
  v_key     uuid;
  v_status  public.question_status;
  v_x       jsonb;
  v_ins     int := 0;
  v_upd     int := 0;
  v_pos     int;
  v_ids     uuid[];
  i         int;
begin
  begin
    v_subject := (p ->> 'subject_id')::uuid;
  exception when others then
    raise exception 'Ongeldig vak' using errcode = '22023';
  end;
  if v_subject is null or not exists (select 1 from public.subjects where id = v_subject) then
    raise exception 'Ongeldig vak' using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'ops') <> 'array' or jsonb_array_length(p -> 'ops') > 3000 then
    raise exception 'Ongeldige lijst met wijzigingen' using errcode = '22023';
  end if;

  v_before := public._result_counts();
  insert into public.import_batches (subject_id, file_name, created_by, status, report)
  values (v_subject, left(coalesce(p ->> 'file_name', 'import.xlsx'), 200), v_uid, 'voorbeeld',
          jsonb_build_object('summary', coalesce(p -> 'summary', '{}'::jsonb), 'kind', 'aanvullen'))
  returning id into v_batch;

  for v_op in select * from jsonb_array_elements(p -> 'ops') loop
    v_row := nullif(v_op ->> 'row', '')::int;
    begin
      v_qid := (v_op ->> 'id')::uuid;
    exception when others then
      raise exception 'Rij %: ongeldige id', v_row using errcode = '22023';
    end;

    if v_op ->> 'op' = 'insert' then
      -- ---------------- nieuwe vraag ----------------
      select coalesce(array_agg(btrim(x) order by o), '{}') into v_texts
        from jsonb_array_elements_text(coalesce(v_op -> 'options', '[]'::jsonb)) with ordinality t(x, o);
      v_n  := cardinality(v_texts);
      v_ci := nullif(v_op ->> 'correct_index', '')::int;
      if v_qid is null or btrim(coalesce(v_op ->> 'text', '')) = '' or v_n < 2 or v_n > 5
         or exists (select 1 from unnest(v_texts) x where char_length(x) = 0 or char_length(x) > 2000)
         or (v_ci is not null and (v_ci < 0 or v_ci >= v_n)) then
        raise exception 'Rij %: ongeldige vraag', v_row using errcode = '22023';
      end if;
      v_status := case when v_op ->> 'status' = 'inactief' then 'inactief'
                       when v_ci is not null then 'actief' else 'onvolledig' end;
      begin
        insert into public.questions (id, subject_id, text, status, answer_confirmed, content_hash, import_batch_id)
        values (v_qid, v_subject, btrim(v_op ->> 'text'), v_status,
                coalesce((v_op ->> 'answer_confirmed')::boolean, true),
                public._content_hash(btrim(v_op ->> 'text'), v_texts), v_batch);
      exception when unique_violation then
        raise exception 'Rij %: deze vraag staat al in de vragenbank (zelfde vraag en antwoorden).', v_row
          using errcode = '23505';
      end;
      v_key := null;
      for i in 1 .. v_n loop
        insert into public.question_options (question_id, text, position)
        values (v_qid, v_texts[i], i - 1) returning id into v_opt;
        if v_ci = i - 1 then v_key := v_opt; end if;
      end loop;
      insert into public.question_keys (question_id, correct_option_id, explanation)
      values (v_qid, v_key, nullif(left(btrim(coalesce(v_op ->> 'explanation', '')), 5000), ''));
      begin
        perform public._set_question_meta(v_qid, coalesce(v_op -> 'meta', '{}'::jsonb), false);
      exception when others then
        raise exception 'Rij %: %', v_row, sqlerrm using errcode = '22023';
      end;
      if jsonb_array_length(coalesce(v_op -> 'images', '[]'::jsonb)) > 0 then
        perform public._set_question_images(v_qid, v_op -> 'images');
      end if;
      insert into public.import_changes (batch_id, question_id, kind) values (v_batch, v_qid, 'insert');
      v_ins := v_ins + 1;

    elsif v_op ->> 'op' = 'update' then
      -- ---------------- bestaande vraag aanvullen ----------------
      select * into v_q from public.questions where id = v_qid for update;
      if v_q.id is null or v_q.subject_id <> v_subject then
        raise exception 'Rij %: de vraag bestaat niet (meer) in dit vak', v_row using errcode = 'P0002';
      end if;
      if exists (select 1 from public.import_changes c join public.import_batches b on b.id = c.batch_id
                 where c.batch_id = v_batch and c.question_id = v_qid) then
        raise exception 'Rij %: deze vraag wordt al door een andere rij gewijzigd', v_row using errcode = '22023';
      end if;
      insert into public.import_changes (batch_id, question_id, kind, before)
      values (v_batch, v_qid, 'update', public._question_snapshot(v_qid));

      if v_op ? 'text' then
        if btrim(coalesce(v_op ->> 'text', '')) = '' or char_length(v_op ->> 'text') > 5000 then
          raise exception 'Rij %: ongeldige vraagtekst', v_row using errcode = '22023';
        end if;
        update public.questions set text = btrim(v_op ->> 'text') where id = v_qid;
      end if;

      v_ids := '{}';
      if v_op ? 'options' then
        if jsonb_typeof(v_op -> 'options') <> 'array' or jsonb_array_length(v_op -> 'options') > 5 then
          raise exception 'Rij %: ongeldige antwoorden', v_row using errcode = '22023';
        end if;
        for v_x in select * from jsonb_array_elements(v_op -> 'options') loop
          if btrim(coalesce(v_x ->> 'text', '')) = '' or char_length(v_x ->> 'text') > 2000 then
            raise exception 'Rij %: een antwoord is leeg of te lang', v_row using errcode = '22023';
          end if;
          if nullif(v_x ->> 'id', '') is not null then
            update public.question_options set text = btrim(v_x ->> 'text')
             where id = (v_x ->> 'id')::uuid and question_id = v_qid
            returning id into v_opt;
            if v_opt is null then
              raise exception 'Rij %: antwoord hoort niet bij deze vraag', v_row using errcode = '22023';
            end if;
          else
            select coalesce(max(position), -1) + 1 into v_pos from public.question_options where question_id = v_qid;
            if v_pos > 4 then
              raise exception 'Rij %: meer dan 5 antwoorden', v_row using errcode = '22023';
            end if;
            insert into public.question_options (question_id, text, position)
            values (v_qid, btrim(v_x ->> 'text'), v_pos) returning id into v_opt;
          end if;
          v_ids := v_ids || v_opt;
          v_opt := null;
        end loop;
      end if;
      if v_op ? 'text' or v_op ? 'options' then
        update public.questions
           set content_hash = public._content_hash(text,
                 array(select o.text from public.question_options o where o.question_id = v_qid order by o.position))
         where id = v_qid;
      end if;

      -- juist antwoord: enkel aanvullen, nooit een bestaand antwoord wijzigen
      v_key := null;
      if nullif(v_op ->> 'correct_option_id', '') is not null then
        v_key := (v_op ->> 'correct_option_id')::uuid;
      elsif nullif(v_op ->> 'correct_index', '') is not null then
        v_key := v_ids[(v_op ->> 'correct_index')::int + 1];
      end if;
      if v_key is not null then
        if not exists (select 1 from public.question_options where id = v_key and question_id = v_qid) then
          raise exception 'Rij %: juist antwoord hoort niet bij deze vraag', v_row using errcode = '22023';
        end if;
        insert into public.question_keys (question_id, correct_option_id) values (v_qid, v_key)
        on conflict (question_id) do update set correct_option_id = excluded.correct_option_id
          where public.question_keys.correct_option_id is null;
      end if;

      if v_op ? 'explanation' then
        insert into public.question_keys (question_id, explanation)
        values (v_qid, nullif(left(btrim(coalesce(v_op ->> 'explanation', '')), 5000), ''))
        on conflict (question_id) do update set explanation = excluded.explanation;
      end if;
      if v_op ? 'answer_confirmed' then
        update public.questions set answer_confirmed = (v_op ->> 'answer_confirmed')::boolean where id = v_qid;
      end if;
      if v_op ? 'meta' then
        if (v_op -> 'meta') ? 'extra_explanation'
           and exists (select 1 from public.question_keys where question_id = v_qid and extra_locked)
           and not coalesce((v_op ->> 'unlock_extra')::boolean, false) then
          raise exception 'Rij %: de extra uitleg is vergrendeld (overgenomen uit een notitie)', v_row using errcode = '22023';
        end if;
        if coalesce((v_op ->> 'unlock_extra')::boolean, false) then
          update public.question_keys set extra_locked = false where question_id = v_qid;
        end if;
        begin
          perform public._set_question_meta(v_qid, v_op -> 'meta', false);
        exception when others then
          raise exception 'Rij %: %', v_row, sqlerrm using errcode = '22023';
        end;
      end if;
      if v_op ? 'images' then
        perform public._set_question_images(v_qid, v_op -> 'images');
      end if;

      -- status: expliciet uit Excel, of een onvolledige vraag die nu een juist antwoord heeft
      select * into v_q from public.questions where id = v_qid;
      v_status := v_q.status;
      if v_op ->> 'status' = 'inactief' then
        v_status := 'inactief';
      elsif v_op ->> 'status' = 'actief' or v_q.status = 'onvolledig' then
        v_status := case when exists (select 1 from public.question_keys
                                       where question_id = v_qid and correct_option_id is not null)
                              and (select count(*) from public.question_options where question_id = v_qid) >= 2
                         then 'actief' else 'onvolledig' end;
      end if;
      if v_status <> v_q.status then
        update public.questions set status = v_status where id = v_qid;
      end if;
      v_upd := v_upd + 1;
    else
      raise exception 'Rij %: onbekende bewerking', v_row using errcode = '22023';
    end if;
  end loop;

  -- integriteit nu al controleren (anders pas bij het einde van de transactie)
  set constraints all immediate;
  set constraints all deferred;

  v_after := public._result_counts();
  if v_after <> v_before then
    raise exception 'Veiligheidsstop: de tellingen van antwoorden of resultaten veranderden (% -> %). Er is niets gewijzigd.',
      v_before, v_after using errcode = 'P0001';
  end if;

  update public.import_batches
     set status = 'bevestigd', committed_at = now(),
         report = report || jsonb_build_object('counts_before', v_before, 'counts_after', v_after,
                                               'inserted', v_ins, 'updated', v_upd)
   where id = v_batch;
  return jsonb_build_object('batch_id', v_batch, 'inserted', v_ins, 'updated', v_upd,
                            'counts_before', v_before, 'counts_after', v_after);
end $$;

-- ---------------------------------------------------------------------
-- Laatste import van een vak terugdraaien
--  * aangevulde vragen krijgen hun vorige toestand terug
--  * nieuwe vragen: verwijderd, of verborgen (inactief) als er intussen
--    al antwoorden, statistieken, vlaggen of notities aan hangen
--  * resultaten worden nooit gewist
-- ---------------------------------------------------------------------
create or replace function public.admin_import_undo(p_batch uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_admin();
  v_b       public.import_batches;
  v_before  jsonb;
  v_after   jsonb;
  v_c       public.import_changes;
  v_s       jsonb;
  v_o       jsonb;
  v_restored int := 0;
  v_deleted  int := 0;
  v_hidden   int := 0;
  v_kept     int := 0;
  v_used     boolean;
begin
  select * into v_b from public.import_batches where id = p_batch for update;
  if v_b.id is null or v_b.status <> 'bevestigd' or v_b.undone_at is not null
     or not exists (select 1 from public.import_changes where batch_id = p_batch) then
    raise exception 'Deze import kan niet teruggedraaid worden' using errcode = '22023';
  end if;
  if exists (select 1 from public.import_batches b
             where b.subject_id = v_b.subject_id and b.status = 'bevestigd' and b.undone_at is null
               and b.committed_at > v_b.committed_at) then
    raise exception 'Enkel de laatste import van dit vak kan teruggedraaid worden' using errcode = '22023';
  end if;
  v_before := public._result_counts();

  for v_c in select * from public.import_changes where batch_id = p_batch order by id desc loop
    if v_c.kind = 'insert' then
      v_used := exists (select 1 from public.attempt_questions where question_id = v_c.question_id)
             or exists (select 1 from public.question_stats where question_id = v_c.question_id)
             or exists (select 1 from public.flags where question_id = v_c.question_id)
             or exists (select 1 from public.notes where question_id = v_c.question_id)
             or exists (select 1 from public.question_reports where question_id = v_c.question_id);
      if to_regclass('public.learn_items') is not null and not v_used then
        execute 'select exists (select 1 from public.learn_items where question_id = $1)' into v_used using v_c.question_id;
      end if;
      if v_used then
        update public.questions set status = 'inactief' where id = v_c.question_id;
        v_hidden := v_hidden + 1;
      else
        delete from public.questions where id = v_c.question_id;
        v_deleted := v_deleted + 1;
      end if;
      continue;
    end if;

    v_s := v_c.before;
    if not exists (select 1 from public.questions where id = v_c.question_id) then
      continue;
    end if;
    -- antwoorden die de import toevoegde: weg, tenzij iemand ze al koos
    for v_o in select jsonb_build_object('id', o.id) from public.question_options o
               where o.question_id = v_c.question_id
                 and not exists (select 1 from jsonb_array_elements(v_s -> 'options') x where (x ->> 'id')::uuid = o.id) loop
      if exists (select 1 from public.attempt_answers where selected_option_id = (v_o ->> 'id')::uuid)
         or exists (select 1 from public.attempt_questions where (v_o ->> 'id')::uuid = any (option_order))
         or exists (select 1 from public.question_keys where correct_option_id = (v_o ->> 'id')::uuid
                    and not ((v_s -> 'key' ->> 'correct_option_id') is not distinct from (v_o ->> 'id'))) then
        v_kept := v_kept + 1;
        if exists (select 1 from public.question_keys where correct_option_id = (v_o ->> 'id')::uuid) then
          update public.question_keys set correct_option_id = nullif(v_s -> 'key' ->> 'correct_option_id', '')::uuid
           where question_id = v_c.question_id;
        end if;
        if not exists (select 1 from public.attempt_answers where selected_option_id = (v_o ->> 'id')::uuid)
           and not exists (select 1 from public.attempt_questions where (v_o ->> 'id')::uuid = any (option_order)) then
          delete from public.question_options where id = (v_o ->> 'id')::uuid;
          v_kept := v_kept - 1;
        end if;
      else
        delete from public.question_options where id = (v_o ->> 'id')::uuid;
      end if;
    end loop;
    update public.question_options o set text = x ->> 'text'
      from jsonb_array_elements(v_s -> 'options') x
     where o.id = (x ->> 'id')::uuid and o.question_id = v_c.question_id and o.text <> x ->> 'text';
    update public.questions set
      text = v_s -> 'question' ->> 'text',
      status = (v_s -> 'question' ->> 'status')::public.question_status,
      answer_confirmed = (v_s -> 'question' ->> 'answer_confirmed')::boolean,
      content_hash = v_s -> 'question' ->> 'content_hash',
      topic = v_s -> 'question' ->> 'topic',
      question_code = v_s -> 'question' ->> 'question_code',
      source = v_s -> 'question' ->> 'source',
      source_detail = v_s -> 'question' ->> 'source_detail',
      fixed_order = coalesce((v_s -> 'question' ->> 'fixed_order')::boolean, false),
      added_on = nullif(v_s -> 'question' ->> 'added_on', '')::date
     where id = v_c.question_id;
    if v_s -> 'key' is null or jsonb_typeof(v_s -> 'key') = 'null' then
      delete from public.question_keys where question_id = v_c.question_id;
    else
      insert into public.question_keys (question_id, correct_option_id, explanation, extra_explanation, extra_locked)
      values (v_c.question_id, nullif(v_s -> 'key' ->> 'correct_option_id', '')::uuid, v_s -> 'key' ->> 'explanation',
              v_s -> 'key' ->> 'extra_explanation', coalesce((v_s -> 'key' ->> 'extra_locked')::boolean, false))
      on conflict (question_id) do update set
        correct_option_id = excluded.correct_option_id, explanation = excluded.explanation,
        extra_explanation = excluded.extra_explanation, extra_locked = excluded.extra_locked;
    end if;
    perform public._set_question_images(v_c.question_id, coalesce(v_s -> 'images', '[]'::jsonb));
    v_restored := v_restored + 1;
  end loop;

  set constraints all immediate;
  set constraints all deferred;
  v_after := public._result_counts();
  if v_after <> v_before then
    raise exception 'Veiligheidsstop: de tellingen van antwoorden of resultaten zouden veranderen. Er is niets gewijzigd.'
      using errcode = 'P0001';
  end if;
  update public.import_batches set undone_at = now(),
         report = report || jsonb_build_object('undo', jsonb_build_object('restored', v_restored,
                    'deleted', v_deleted, 'hidden', v_hidden, 'kept_options', v_kept, 'by', v_uid))
   where id = p_batch;
  return jsonb_build_object('restored', v_restored, 'deleted', v_deleted, 'hidden', v_hidden, 'kept_options', v_kept);
end $$;

-- importlogboek (laatste 50)
create or replace function public.admin_import_log()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return coalesce((select jsonb_agg(x order by x ->> 'committed_at' desc) from (
    select jsonb_build_object('id', b.id, 'subject', s.name, 'subject_id', b.subject_id, 'file_name', b.file_name,
             'committed_at', b.committed_at, 'undone_at', b.undone_at, 'summary', b.report -> 'summary',
             'inserted', b.report -> 'inserted', 'updated', b.report -> 'updated',
             'counts_before', b.report -> 'counts_before', 'counts_after', b.report -> 'counts_after',
             'undo', b.report -> 'undo',
             'undoable', b.undone_at is null and exists (select 1 from public.import_changes c where c.batch_id = b.id)
               and not exists (select 1 from public.import_batches b2 where b2.subject_id = b.subject_id
                                 and b2.status = 'bevestigd' and b2.undone_at is null and b2.committed_at > b.committed_at)) x
    from public.import_batches b join public.subjects s on s.id = b.subject_id
    where b.status = 'bevestigd'
    order by b.committed_at desc nulls last limit 50) t), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Uitvoerrechten
-- ---------------------------------------------------------------------
revoke execute on function public._result_counts(), public._question_snapshot(uuid),
  public._set_question_images(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_import_snapshot(uuid), public.admin_import_apply(jsonb),
  public.admin_import_undo(uuid), public.admin_import_log() from public, anon;
grant execute on function public.admin_import_snapshot(uuid), public.admin_import_apply(jsonb),
  public.admin_import_undo(uuid), public.admin_import_log() to authenticated;
