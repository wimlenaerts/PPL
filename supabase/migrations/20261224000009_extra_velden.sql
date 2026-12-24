-- =====================================================================
-- PPL-oefentool: extra velden per vraag (fase 1)
--
-- Vult alleen aan: er wordt geen kolom of tabel verwijderd of hernoemd,
-- en de interne id's van de vragen blijven dezelfde.
--
--  questions.question_code   vaste code uit Excel (vraag_code), bv. MET-012;
--                            uniek per vak, altijd in hoofdletters
--  questions.topic           bestond al: het thema binnen het vak (thema)
--  questions.source          herkomst (bron)
--  questions.source_detail   herkomst in detail (bron_detail)
--  questions.fixed_order     ja = antwoorden niet door elkaar zetten (volgorde_vast)
--  questions.added_on        datum waarop de vraag toegevoegd werd (toegevoegd)
--  questions.match_key       vingerafdruk "match_sleutel" (16 tekens), automatisch
--                            bijgehouden; zelfde berekening als shared/import/matchKey.ts
--  question_keys.extra_explanation  verdieping (extra_uitleg). Staat bij het
--                            juiste antwoord, zodat ze pas na het antwoorden zichtbaar is.
--
-- Migratie 0008 (unieke vingerafdruk) blijft los hiervan uit te voeren.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Vingerafdruk "match_sleutel"
-- ---------------------------------------------------------------------
create or replace function public._mk_norm(p text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(
               lower(regexp_replace(normalize(coalesce(p, ''), NFKD), '[^\u0001-\u007f]', '', 'g')),
               '^\s+|\s+$', '', 'g'),
             '^\(?nr\.?\s*\d+\)?', ''),
           '[^a-z0-9]', '', 'g');
$$;

create or replace function public._match_key(p_text text, p_options text[])
returns text language sql immutable set search_path = '' as $$
  select left(encode(sha256(convert_to(array_to_string(
    array[public._mk_norm(p_text)] ||
    array(select public._mk_norm(o) from unnest(coalesce(p_options, '{}')) o
          where btrim(coalesce(o, '')) <> ''
          order by public._mk_norm(o) collate "C"),
    '|'), 'UTF8')), 'hex'), 16);
$$;

-- ---------------------------------------------------------------------
-- Nieuwe kolommen
-- ---------------------------------------------------------------------
alter table public.questions
  add column if not exists question_code text
    check (question_code ~ '^[A-Z0-9][A-Z0-9._-]{0,39}$'),
  add column if not exists source text check (char_length(source) <= 100),
  add column if not exists source_detail text check (char_length(source_detail) <= 300),
  add column if not exists fixed_order boolean not null default false,
  add column if not exists added_on date,
  add column if not exists match_key text check (match_key ~ '^[0-9a-f]{16}$');

alter table public.questions
  add constraint questions_subject_code_key unique (subject_id, question_code);
create index if not exists questions_match_key_idx on public.questions (subject_id, match_key);

alter table public.question_keys
  add column if not exists extra_explanation text check (char_length(extra_explanation) <= 10000);

-- match_sleutel van de bestaande vragen invullen, zonder hun wijzigingsdatum aan te passen
alter table public.questions disable trigger questions_touch;
update public.questions q
   set match_key = public._match_key(q.text,
         array(select o.text from public.question_options o where o.question_id = q.id))
 where q.match_key is null;
-- de uitgestelde controles van die update nu al afwerken (zie migratie 0007)
set constraints all immediate;
alter table public.questions enable trigger questions_touch;

-- match_sleutel bijhouden bij elke wijziging van de vraag of haar antwoorden.
-- Uitgesteld tot het einde van de transactie, net als de vingerafdruk.
create or replace function public._refresh_match_key()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_qid  uuid;
  v_text text;
  v_key  text;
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
  v_key := public._match_key(v_text,
             array(select o.text from public.question_options o where o.question_id = v_qid));
  update public.questions set match_key = v_key
   where id = v_qid and match_key is distinct from v_key;
  return null;
end $$;

drop trigger if exists questions_match_key on public.questions;
create constraint trigger questions_match_key
  after insert or update of text on public.questions
  deferrable initially deferred
  for each row execute function public._refresh_match_key();
drop trigger if exists question_options_match_key on public.question_options;
create constraint trigger question_options_match_key
  after insert or update or delete on public.question_options
  deferrable initially deferred
  for each row execute function public._refresh_match_key();

-- ---------------------------------------------------------------------
-- Extra velden schrijven. p bevat de velden die gewijzigd mogen worden.
--  p_clear = true  (Beheer › Vragen): een lege waarde maakt het veld leeg.
--  p_clear = false (import): een lege waarde wijzigt niets.
-- Geeft true terug als er iets veranderd is.
-- ---------------------------------------------------------------------
create or replace function public._set_question_meta(p_qid uuid, p jsonb, p_clear boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_q       public.questions;
  v_k       public.question_keys;
  v_code    text;
  v_topic   text;
  v_src     text;
  v_det     text;
  v_fixed   boolean;
  v_added   date;
  v_extra   text;
  v_changed boolean := false;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    return false;
  end if;
  select * into v_q from public.questions where id = p_qid;
  if v_q.id is null then
    raise exception 'Vraag niet gevonden' using errcode = 'P0002';
  end if;
  select * into v_k from public.question_keys where question_id = p_qid;
  begin
    v_code  := upper(nullif(btrim(coalesce(p ->> 'question_code', '')), ''));
    v_topic := left(nullif(btrim(coalesce(p ->> 'topic', '')), ''), 100);
    v_src   := left(nullif(btrim(coalesce(p ->> 'source', '')), ''), 100);
    v_det   := left(nullif(btrim(coalesce(p ->> 'source_detail', '')), ''), 300);
    v_fixed := nullif(p ->> 'fixed_order', '')::boolean;
    v_added := nullif(p ->> 'added_on', '')::date;
    v_extra := left(nullif(btrim(coalesce(p ->> 'extra_explanation', '')), ''), 10000);
  exception when others then
    raise exception 'Ongeldige extra velden' using errcode = '22023';
  end;
  if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9._-]{0,39}$' then
    raise exception 'Vraagcode % is ongeldig (enkel letters, cijfers, punt, - en _; max. 40 tekens)', v_code
      using errcode = '22023';
  end if;
  if v_code is not null and exists (select 1 from public.questions
       where subject_id = v_q.subject_id and question_code = v_code and id <> p_qid) then
    raise exception 'Vraagcode % bestaat al bij een andere vraag in dit vak', v_code using errcode = '23505';
  end if;

  if p ? 'question_code' and (v_code is not null or p_clear) and v_q.question_code is distinct from v_code then
    v_q.question_code := v_code; v_changed := true;
  end if;
  if p ? 'topic' and (v_topic is not null or p_clear) and v_q.topic is distinct from v_topic then
    v_q.topic := v_topic; v_changed := true;
  end if;
  if p ? 'source' and (v_src is not null or p_clear) and v_q.source is distinct from v_src then
    v_q.source := v_src; v_changed := true;
  end if;
  if p ? 'source_detail' and (v_det is not null or p_clear) and v_q.source_detail is distinct from v_det then
    v_q.source_detail := v_det; v_changed := true;
  end if;
  if p ? 'fixed_order' and v_fixed is not null and v_q.fixed_order is distinct from v_fixed then
    v_q.fixed_order := v_fixed; v_changed := true;
  end if;
  if p ? 'added_on' and (v_added is not null or p_clear) and v_q.added_on is distinct from v_added then
    v_q.added_on := v_added; v_changed := true;
  end if;
  if v_changed then
    update public.questions
       set question_code = v_q.question_code, topic = v_q.topic, source = v_q.source,
           source_detail = v_q.source_detail, fixed_order = v_q.fixed_order, added_on = v_q.added_on
     where id = p_qid;
  end if;

  if p ? 'extra_explanation' and (v_extra is not null or p_clear)
     and v_k.extra_explanation is distinct from v_extra then
    insert into public.question_keys (question_id, extra_explanation)
    values (p_qid, v_extra)
    on conflict (question_id) do update set extra_explanation = excluded.extra_explanation;
    v_changed := true;
  end if;
  return v_changed;
end $$;


-- ---------------------------------------------------------------------
-- Vraag bewaren in Beheer: ook de extra velden.
-- p: zoals voorheen, plus question_code?, source?, source_detail?, fixed_order?,
--    added_on?, extra_explanation?. Enkel meegegeven velden wijzigen.
-- ---------------------------------------------------------------------
create or replace function public.admin_save_question(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid      uuid := public._require_admin();
  v_id       uuid;
  v_subject  uuid;
  v_section  uuid;
  v_text     text;
  v_topic    text;
  v_status   public.question_status;
  v_conf     boolean;
  v_expl     text;
  v_opts     jsonb;
  v_n        int;
  v_ci       int;
  v_keep     uuid[] := '{}';
  v_opt_id   uuid;
  v_correct  uuid;
  v_texts    text[];
  i          int;
begin
  begin
    v_id      := nullif(p ->> 'id', '')::uuid;
    v_subject := (p ->> 'subject_id')::uuid;
    v_section := nullif(p ->> 'section_id', '')::uuid;
    v_text    := btrim(p ->> 'text');
    v_topic   := nullif(btrim(coalesce(p ->> 'topic', '')), '');
    v_status  := coalesce(nullif(p ->> 'status', ''), 'actief')::public.question_status;
    v_conf    := coalesce((p ->> 'answer_confirmed')::boolean, true);
    v_expl    := nullif(btrim(coalesce(p ->> 'explanation', '')), '');
    v_opts    := p -> 'options';
    v_ci      := (p ->> 'correct_index')::int;
  exception when others then
    raise exception 'Ongeldige invoer' using errcode = '22023';
  end;
  if v_subject is null or not exists (select 1 from public.subjects where id = v_subject) then
    raise exception 'Kies een geldig vak' using errcode = '22023';
  end if;
  if v_text is null or char_length(v_text) = 0 or char_length(v_text) > 5000 then
    raise exception 'Vraagtekst ontbreekt of is te lang' using errcode = '22023';
  end if;
  if jsonb_typeof(v_opts) <> 'array' then
    raise exception 'Opties ontbreken' using errcode = '22023';
  end if;
  v_n := jsonb_array_length(v_opts);
  if v_n > 5 then
    raise exception 'Maximaal 5 opties' using errcode = '22023';
  end if;
  select array_agg(btrim(o ->> 'text') order by ord) into v_texts
  from jsonb_array_elements(v_opts) with ordinality as t(o, ord);
  if v_n > 0 and exists (select 1 from unnest(v_texts) x where x is null or char_length(x) = 0 or char_length(x) > 2000) then
    raise exception 'Elke optie moet tekst hebben (max. 2000 tekens)' using errcode = '22023';
  end if;
  if v_ci is not null and (v_ci < 0 or v_ci >= v_n) then
    raise exception 'Juist antwoord verwijst naar een onbestaande optie' using errcode = '22023';
  end if;
  if v_status = 'actief' and (v_n < 2 or v_ci is null) then
    raise exception 'Een actieve vraag heeft 2 tot 5 opties en een juist antwoord nodig' using errcode = '22023';
  end if;

  if v_id is null then
    insert into public.questions (subject_id, section_id, topic, text, status, answer_confirmed, content_hash)
    values (v_subject, v_section, v_topic, v_text, v_status, v_conf, public._content_hash(v_text, coalesce(v_texts, '{}')))
    returning id into v_id;
  else
    update public.questions
       set subject_id = v_subject, section_id = v_section, topic = v_topic, text = v_text,
           status = v_status, answer_confirmed = v_conf,
           content_hash = public._content_hash(v_text, coalesce(v_texts, '{}'))
     where id = v_id;
    if not found then
      raise exception 'Vraag niet gevonden' using errcode = 'P0002';
    end if;
  end if;

  -- sleutel tijdelijk loskoppelen zodat opties vrij te wijzigen zijn
  insert into public.question_keys (question_id, correct_option_id, explanation)
  values (v_id, null, v_expl)
  on conflict (question_id) do update set correct_option_id = null, explanation = excluded.explanation;

  -- tijdelijke posities om botsingen op (question_id, position) te vermijden
  update public.question_options set position = position + 5 where question_id = v_id and position < 5;

  for i in 0 .. v_n - 1 loop
    v_opt_id := nullif(v_opts -> i ->> 'id', '')::uuid;
    if v_opt_id is not null and exists (
      select 1 from public.question_options where id = v_opt_id and question_id = v_id
    ) then
      update public.question_options set text = v_texts[i + 1], position = i where id = v_opt_id;
    else
      insert into public.question_options (question_id, text, position)
      values (v_id, v_texts[i + 1], i) returning id into v_opt_id;
    end if;
    v_keep := v_keep || v_opt_id;
    if v_ci = i then v_correct := v_opt_id; end if;
  end loop;
  delete from public.question_options where question_id = v_id and not (id = any (v_keep));

  update public.question_keys set correct_option_id = v_correct where question_id = v_id;
  -- extra velden: enkel wijzigen als ze meegegeven zijn; leeg = leegmaken
  perform public._set_question_meta(v_id, p - 'topic', true);
  return v_id;
exception
  when unique_violation then
    if sqlerrm like 'Vraagcode %' then
      raise;
    end if;
    if sqlerrm like '%questions_subject_code_key%' then
      raise exception 'Deze vraagcode bestaat al bij een andere vraag in dit vak' using errcode = '23505';
    end if;
    raise exception 'Er bestaat al een identieke vraag in dit vak' using errcode = '23505';
end $$;

-- Volledige vraag voor de beheerder (inclusief antwoord en extra uitleg)
create or replace function public.admin_get_question(p_question uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return (
    select to_jsonb(q) || jsonb_build_object(
      'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text) order by o.position), '[]'::jsonb)
                  from public.question_options o where o.question_id = q.id),
      'correct_option_id', k.correct_option_id,
      'explanation', k.explanation,
      'extra_explanation', k.extra_explanation,
      'images', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'path', i.storage_path) order by i.sort_order), '[]'::jsonb)
                 from public.question_images i where i.question_id = q.id))
    from public.questions q left join public.question_keys k on k.question_id = q.id
    where q.id = p_question
  );
end $$;

-- Volledige vragenbank als JSON-back-up
create or replace function public.admin_export()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return jsonb_build_object(
    'exported_at', now(),
    'format', 'ppl-oefentool/2',
    'subjects', (select coalesce(jsonb_agg(to_jsonb(s) order by s.code), '[]'::jsonb) from public.subjects s),
    'sections', (select coalesce(jsonb_agg(to_jsonb(s) order by s.subject_id, s.sort_order), '[]'::jsonb) from public.sections s),
    'questions', (
      select coalesce(jsonb_agg(
        to_jsonb(q) || jsonb_build_object(
          'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text, 'position', o.position)
                                                order by o.position), '[]'::jsonb)
                      from public.question_options o where o.question_id = q.id),
          'correct_option_id', k.correct_option_id,
          'explanation', k.explanation,
          'extra_explanation', k.extra_explanation,
          'images', (select coalesce(jsonb_agg(i.storage_path order by i.sort_order), '[]'::jsonb)
                     from public.question_images i where i.question_id = q.id))
        order by q.created_at), '[]'::jsonb)
      from public.questions q left join public.question_keys k on k.question_id = q.id)
  );
end $$;

-- ---------------------------------------------------------------------
-- Import: extra velden aanvullen (een lege cel wist nooit iets)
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
        perform public._set_question_meta(v_qid, coalesce(v_item -> 'meta', '{}'::jsonb), false);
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
        if public._set_question_meta(v_qid, coalesce(v_item -> 'meta', '{}'::jsonb), false) then
          v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'bijgewerkt', 'question_id', v_qid, 'status', v_status);
        else
          v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'ongewijzigd', 'question_id', v_qid);
        end if;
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
      perform public._set_question_meta(v_qid, coalesce(v_item -> 'meta', '{}'::jsonb), false);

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
-- Uitvoerrechten
-- ---------------------------------------------------------------------
revoke execute on function public._mk_norm(text), public._match_key(text, text[]),
  public._refresh_match_key(), public._set_question_meta(uuid, jsonb, boolean)
  from public, anon, authenticated;
revoke execute on function public.admin_save_question(jsonb), public.admin_get_question(uuid),
  public.admin_export(), public.admin_import_rows(jsonb) from public, anon;
grant execute on function public.admin_save_question(jsonb), public.admin_get_question(uuid),
  public.admin_export(), public.admin_import_rows(jsonb) to authenticated;
