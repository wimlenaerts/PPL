-- =====================================================================
-- PPL-oefentool: import via Excel (vervangt de Word-import)
--  * elke vraag onthoudt uit welke upload ze komt (enkel voor de admin
--    zinvol: import_batches is enkel voor admin leesbaar)
--  * een volledige upload kan op inactief en terug op actief
--  * geen herkomst meer in de vragen zelf (source_ref leeg)
-- =====================================================================

alter table public.questions
  add column if not exists import_batch_id uuid references public.import_batches (id) on delete set null;
create index if not exists questions_batch_idx on public.questions (import_batch_id);

-- bestaande Word-imports koppelen aan hun upload (de upload bewaarde welke vragen hij toevoegde)
update public.questions q
   set import_batch_id = b.id
  from public.import_batches b,
       jsonb_array_elements(coalesce(b.report -> 'commit', '[]'::jsonb)) r
 where r ->> 'result' = 'toegevoegd'
   and (r ->> 'question_id')::uuid = q.id
   and q.import_batch_id is null;

-- geen bronverwijzing meer bij de vragen
update public.questions set source_ref = null where source_ref is not null;

-- importmap: ook Excel en zip toelaten
update storage.buckets
   set allowed_mime_types = array[
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         'application/zip', 'application/x-zip-compressed',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream'],
       file_size_limit = 52428800
 where id = 'imports';

-- ---------------------------------------------------------------------
-- Rijen uit Excel toevoegen of bijwerken (één upload, één vak).
-- p: { subject_id, batch_id, items: [{
--        id, is_new, text, options:[text], correct_index|null,
--        answer_confirmed, explanation, status ('actief'|'inactief'),
--        images: [storage_path] }] }
-- Resultaat: { results: [{index, result, question_id?, message?}], removed_images: [path] }
--   result: toegevoegd | bijgewerkt | ongewijzigd | bestaat_al | fout
-- Bij bijwerken blijven de ids van ongewijzigde opties behouden, zodat
-- statistieken en oude testresultaten blijven kloppen.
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
        select id into v_match from public.questions where subject_id = v_subject and content_hash = v_hash;
        if v_match is not null then
          v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'bestaat_al', 'question_id', v_match);
          v_match := null;
          continue;
        end if;
        insert into public.questions (id, subject_id, text, status, answer_confirmed, content_hash, import_batch_id)
        values (v_qid, v_subject, v_text, v_status, v_conf, v_hash, v_batch);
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
-- Overzicht van uploads en een upload (de)activeren
-- ---------------------------------------------------------------------
create or replace function public.admin_list_batches()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return coalesce((
    select jsonb_agg(x order by x.created_at desc) from (
      select b.id, b.file_name, b.created_at, b.committed_at, s.code as subject_code, s.name as subject_name,
             count(q.id) as questions,
             count(q.id) filter (where q.status = 'actief') as active,
             count(q.id) filter (where q.status = 'onvolledig') as incomplete,
             count(q.id) filter (where q.status = 'inactief') as inactive,
             (select count(*) from jsonb_array_elements(coalesce(b.report -> 'commit', '[]'::jsonb)) r
               where r ->> 'result' = 'bijgewerkt') as updated
      from public.import_batches b
      join public.subjects s on s.id = b.subject_id
      left join public.questions q on q.import_batch_id = b.id
      where b.status = 'bevestigd'
      group by b.id, s.code, s.name
    ) x), '[]'::jsonb);
end $$;

create or replace function public.admin_batch_set_active(p_batch uuid, p_active boolean)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public._require_admin();
  v_n   int;
begin
  if p_active is null or not exists (select 1 from public.import_batches where id = p_batch) then
    raise exception 'Upload niet gevonden' using errcode = 'P0002';
  end if;
  if p_active then
    update public.questions q
       set status = case
             when (select k.correct_option_id from public.question_keys k where k.question_id = q.id) is not null
              and (select count(*) from public.question_options o where o.question_id = q.id) >= 2
             then 'actief'::public.question_status else 'onvolledig'::public.question_status end
     where q.import_batch_id = p_batch and q.status = 'inactief';
  else
    update public.questions set status = 'inactief'
     where import_batch_id = p_batch and status <> 'inactief';
  end if;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function public.admin_import_rows(jsonb), public.admin_list_batches(),
  public.admin_batch_set_active(uuid, boolean) from public, anon;
grant execute on function public.admin_import_rows(jsonb), public.admin_list_batches(),
  public.admin_batch_set_active(uuid, boolean) to authenticated;
