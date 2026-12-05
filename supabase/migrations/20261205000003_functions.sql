-- =====================================================================
-- PPL-oefentool: serverlogica (database-functies)
--
-- Alle functies zijn SECURITY DEFINER met een leeg search_path en
-- controleren ZELF wie de aanroeper is (auth.uid()) en wat die mag.
-- Het juiste antwoord verlaat de database enkel:
--   * in oefenmodus, NA het beantwoorden van die vraag;
--   * na het indienen van een test;
--   * bij flashcards na het omdraaien;
--   * in de vragenbank;
-- en NOOIT voor een vraag die in een lopende examentest van de
-- gebruiker zit.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Interne hulpfuncties
-- ---------------------------------------------------------------------
create or replace function public._require_active()
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (
    select 1 from public.profiles p where p.id = v_uid and p.active
  ) then
    raise exception 'Niet aangemeld of account gedeactiveerd' using errcode = '42501';
  end if;
  return v_uid;
end $$;

create or replace function public._require_admin()
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (
    select 1 from public.profiles p where p.id = v_uid and p.active and p.role = 'admin'
  ) then
    raise exception 'Alleen voor beheerders' using errcode = '42501';
  end if;
  return v_uid;
end $$;

-- Normalisatie voor het herkennen van dubbels: kleine letters, enkel
-- letters/cijfers, enkele spaties.
create or replace function public._norm(p text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(lower(coalesce(p, '')), '[^[:alnum:]]+', ' ', 'g'));
$$;

create or replace function public._content_hash(p_text text, p_options text[])
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(
    public._norm(p_text) || E'\n' ||
    coalesce((select string_agg(x, E'\n' order by x)
              from unnest(array(select public._norm(o) from unnest(p_options) o)) x), ''),
    'UTF8')), 'hex');
$$;

-- Zit deze vraag in een lopende examentest van deze gebruiker?
create or replace function public._locked_by_exam(p_uid uuid, p_qid uuid, p_except uuid default null)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.attempts a
    join public.attempt_questions aq on aq.attempt_id = a.id
    where a.user_id = p_uid and a.kind = 'test' and a.mode = 'examen'
      and a.status = 'bezig' and aq.question_id = p_qid
      and (p_except is null or a.id <> p_except)
  );
$$;

-- Statistiek bijwerken na een testantwoord.
create or replace function public._record_test_result(p_uid uuid, p_qid uuid, p_correct boolean)
returns void language sql security definer set search_path = '' as $$
  insert into public.question_stats as s (user_id, question_id, times_correct, times_wrong, correct_streak, last_seen)
  values (p_uid, p_qid, case when p_correct then 1 else 0 end, case when p_correct then 0 else 1 end,
          case when p_correct then 1 else 0 end, now())
  on conflict (user_id, question_id) do update set
    times_correct  = s.times_correct + case when p_correct then 1 else 0 end,
    times_wrong    = s.times_wrong   + case when p_correct then 0 else 1 end,
    correct_streak = case when p_correct then s.correct_streak + 1 else 0 end,
    last_seen      = now();
$$;

create or replace function public._record_flashcard(p_uid uuid, p_qid uuid, p_knew boolean)
returns void language sql security definer set search_path = '' as $$
  insert into public.question_stats as s (user_id, question_id, fc_known, fc_unknown, last_seen)
  values (p_uid, p_qid, case when p_knew then 1 else 0 end, case when p_knew then 0 else 1 end, now())
  on conflict (user_id, question_id) do update set
    fc_known   = s.fc_known   + case when p_knew then 1 else 0 end,
    fc_unknown = s.fc_unknown + case when p_knew then 0 else 1 end,
    last_seen  = now();
$$;

-- Tijd bijhouden: telt de tijd sinds de vorige activiteit, met een
-- maximum van 30 s per stap (een gesloten tabblad telt dus niet door).
create or replace function public._touch_attempt(p_attempt uuid)
returns public.attempts language plpgsql security definer set search_path = '' as $$
declare v_a public.attempts;
begin
  update public.attempts
     set time_used_s = time_used_s
           + least(greatest(extract(epoch from (now() - last_active_at)), 0), 30)::int,
         last_active_at = now()
   where id = p_attempt
  returning * into v_a;
  return v_a;
end $$;

-- Laad een poging van de aanroeper (met rijvergrendeling).
create or replace function public._own_attempt(p_attempt uuid)
returns public.attempts language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public._require_active();
  v_a public.attempts;
begin
  select * into v_a from public.attempts where id = p_attempt and user_id = v_uid for update;
  if not found then
    raise exception 'Poging niet gevonden' using errcode = 'P0002';
  end if;
  return v_a;
end $$;

-- ---------------------------------------------------------------------
-- Vragenpool voor een nieuwe test of flashcardsessie
-- ---------------------------------------------------------------------
create or replace function public._pool(p_uid uuid, p jsonb)
returns table (question_id uuid, subject_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_subject   uuid;
  v_sections  uuid[];
  v_qids      uuid[];
  v_selection text := coalesce(p ->> 'selection', 'alle');
  v_images    text := coalesce(p ->> 'images', 'alle');
  v_kind      text := coalesce(p ->> 'kind', 'test');
  v_mode      text := p ->> 'mode';
begin
  begin
    v_subject := nullif(p ->> 'subject_id', '')::uuid;
    if jsonb_typeof(p -> 'section_ids') = 'array' then
      select array_agg(x::uuid) into v_sections from jsonb_array_elements_text(p -> 'section_ids') x;
    end if;
    if jsonb_typeof(p -> 'question_ids') = 'array' then
      select array_agg(x::uuid) into v_qids from jsonb_array_elements_text(p -> 'question_ids') x;
      v_qids := coalesce(v_qids, '{}');
    end if;
  exception when others then
    raise exception 'Ongeldige instellingen' using errcode = '22023';
  end;
  if v_selection not in ('alle', 'nieuw', 'fout', 'gemarkeerd', 'moeilijk') then
    raise exception 'Ongeldige selectie' using errcode = '22023';
  end if;
  if v_images not in ('alle', 'met', 'zonder') then
    raise exception 'Ongeldige afbeeldingskeuze' using errcode = '22023';
  end if;
  if v_qids is not null and cardinality(v_qids) > 1000 then
    raise exception 'Te veel vragen opgegeven' using errcode = '22023';
  end if;

  return query
  select q.id, q.subject_id
  from public.questions q
  join public.subjects sub on sub.id = q.subject_id and sub.active
  left join public.question_stats s on s.user_id = p_uid and s.question_id = q.id
  where q.status = 'actief'
    and (v_subject is null or q.subject_id = v_subject)
    and (v_sections is null or cardinality(v_sections) = 0 or q.section_id = any (v_sections))
    and (v_qids is null or q.id = any (v_qids))
    and (v_images = 'alle'
         or (v_images = 'met') = exists (select 1 from public.question_images i where i.question_id = q.id))
    and case v_selection
          when 'alle' then true
          when 'nieuw' then s.last_seen is null
          when 'fout' then coalesce(s.times_wrong, 0) > 0 and coalesce(s.correct_streak, 0) < 2
          when 'gemarkeerd' then exists (select 1 from public.flags f where f.user_id = p_uid and f.question_id = q.id)
          when 'moeilijk' then coalesce(
                 (s.times_correct + s.times_wrong >= 2
                  and s.times_correct::numeric / (s.times_correct + s.times_wrong) < 0.5)
                 or (s.fc_unknown > 0 and s.fc_unknown >= s.fc_known), false)
        end
    -- vragen uit een lopend examen niet in een oefentest/flashcards stoppen
    and (v_kind = 'test' and v_mode = 'examen' or not public._locked_by_exam(p_uid, q.id));
end $$;

-- Hoeveel vragen zijn er beschikbaar voor deze instellingen?
create or replace function public.count_available(p jsonb)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return (select count(*) from public._pool(v_uid, p));
end $$;

-- ---------------------------------------------------------------------
-- Test of flashcardsessie starten
-- p: { kind: 'test'|'flashcards', mode: 'oefen'|'examen' (enkel test),
--      subject_id?, section_ids?, selection?, images?, count, question_ids? }
-- ---------------------------------------------------------------------
create or replace function public.start_attempt(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_active();
  v_kind    public.attempt_kind;
  v_mode    public.attempt_mode;
  v_subject uuid;
  v_count   int;
  v_id      uuid;
  v_n       int;
  v_limit   int;
  v_pass    int;
  v_ids     uuid[];
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Ongeldige instellingen' using errcode = '22023';
  end if;
  begin
    v_kind    := (p ->> 'kind')::public.attempt_kind;
    v_mode    := nullif(p ->> 'mode', '')::public.attempt_mode;
    v_subject := nullif(p ->> 'subject_id', '')::uuid;
    v_count   := (p ->> 'count')::int;
  exception when others then
    raise exception 'Ongeldige instellingen' using errcode = '22023';
  end;
  if v_kind is null then
    raise exception 'Soort ontbreekt' using errcode = '22023';
  end if;
  if v_kind = 'test' and v_mode is null then
    raise exception 'Kies oefen- of examenmodus' using errcode = '22023';
  end if;
  if v_kind = 'flashcards' then v_mode := null; end if;
  if v_count is null or v_count < 1 or v_count > 500 then
    raise exception 'Aantal vragen moet tussen 1 en 500 liggen' using errcode = '22023';
  end if;
  if v_subject is not null and not exists (
    select 1 from public.subjects where id = v_subject and active
  ) then
    raise exception 'Onbekend vak' using errcode = '22023';
  end if;

  v_ids := array(select x.question_id from public._pool(v_uid, p) x order by random() limit v_count);
  v_n := coalesce(cardinality(v_ids), 0);
  if v_n = 0 then
    raise exception 'Geen vragen beschikbaar voor deze selectie' using errcode = 'P0002';
  end if;

  if v_mode = 'examen' then
    select sum(s.exam_seconds_per_question) into v_limit
    from public.questions q join public.subjects s on s.id = q.subject_id
    where q.id = any (v_ids);
  end if;
  select coalesce((select pass_mark from public.subjects where id = v_subject), 75) into v_pass;

  insert into public.attempts (user_id, kind, mode, subject_id, settings, time_limit_s, pass_mark, total)
  values (v_uid, v_kind, v_mode, v_subject,
          (p - 'question_ids') || jsonb_build_object('from_list', p ? 'question_ids'),
          v_limit, v_pass, v_n)
  returning id into v_id;

  insert into public.attempt_questions (attempt_id, question_id, position, option_order)
  select v_id, t.qid, t.ord,
         array(select o.id from public.question_options o where o.question_id = t.qid order by random())
  from unnest(v_ids) with ordinality as t(qid, ord);

  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- Poging ophalen (zonder antwoorden waar die nog geheim zijn)
-- ---------------------------------------------------------------------
create or replace function public.get_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a        public.attempts := public._own_attempt(p_attempt);
  v_done     boolean;
  v_practice boolean;
  v_fc       boolean;
  v_result   jsonb;
begin
  -- Examen met verstreken tijd: automatisch indienen.
  if v_a.status = 'bezig' and v_a.mode = 'examen'
     and v_a.time_used_s >= v_a.time_limit_s + 15 then
    perform public.submit_attempt(p_attempt);
    select * into v_a from public.attempts where id = p_attempt;
  end if;

  v_done     := v_a.status = 'ingediend';
  v_practice := v_a.kind = 'test' and v_a.mode = 'oefen';
  v_fc       := v_a.kind = 'flashcards';

  select jsonb_build_object(
    'id', v_a.id, 'kind', v_a.kind, 'mode', v_a.mode, 'status', v_a.status,
    'subject_id', v_a.subject_id,
    'subject_name', (select s.code || ' ' || s.name from public.subjects s where s.id = v_a.subject_id),
    'settings', v_a.settings, 'started_at', v_a.started_at, 'submitted_at', v_a.submitted_at,
    'time_limit_s', v_a.time_limit_s, 'time_used_s', v_a.time_used_s,
    'current_index', v_a.current_index, 'correct', v_a.correct, 'total', v_a.total,
    'score_pct', v_a.score_pct, 'pass_mark', v_a.pass_mark, 'passed', v_a.passed,
    'questions', coalesce(jsonb_agg(
      jsonb_build_object(
        'question_id', q.id,
        'position', aq.position,
        'subject_id', q.subject_id,
        'section_id', q.section_id,
        'topic', q.topic,
        'text', q.text,
        'answer_confirmed', q.answer_confirmed,
        'marked', aq.marked,
        'done', aq.done,
        'options', coalesce((
          select jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text)
                           order by array_position(aq.option_order, o.id) nulls last, o.position)
          from public.question_options o where o.question_id = q.id), '[]'::jsonb),
        'images', coalesce((
          select jsonb_agg(i.storage_path order by i.sort_order)
          from public.question_images i where i.question_id = q.id), '[]'::jsonb),
        'answered', aa.question_id is not null,
        'selected_option_id', aa.selected_option_id,
        'knew', aa.knew,
        'is_correct', case when v_done or (v_practice and aa.question_id is not null)
                                or (v_fc and aa.question_id is not null)
                           then aa.is_correct end,
        'correct_option_id', case when v_done or (v_practice and aa.question_id is not null)
                                       or (v_fc and aa.question_id is not null)
                                  then k.correct_option_id end,
        'explanation', case when v_done or (v_practice and aa.question_id is not null)
                                 or (v_fc and aa.question_id is not null)
                            then k.explanation end
      ) order by aq.position), '[]'::jsonb)
  ) into v_result
  from public.attempt_questions aq
  join public.questions q on q.id = aq.question_id
  left join public.attempt_answers aa on aa.attempt_id = aq.attempt_id and aa.question_id = aq.question_id
  left join public.question_keys k on k.question_id = q.id
  where aq.attempt_id = p_attempt;

  return v_result;
end $$;

-- ---------------------------------------------------------------------
-- Hartslag: tijd bijwerken en huidige positie bewaren
-- ---------------------------------------------------------------------
create or replace function public.attempt_heartbeat(p_attempt uuid, p_index integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_a public.attempts := public._own_attempt(p_attempt);
begin
  if v_a.status <> 'bezig' then
    return jsonb_build_object('status', v_a.status);
  end if;
  v_a := public._touch_attempt(p_attempt);
  update public.attempts
     set current_index = greatest(0, least(coalesce(p_index, 0), coalesce(total, 1) - 1))
   where id = p_attempt;
  return jsonb_build_object(
    'status', v_a.status,
    'time_used_s', v_a.time_used_s,
    'time_left_s', case when v_a.time_limit_s is not null
                        then greatest(v_a.time_limit_s - v_a.time_used_s, 0) end);
end $$;

-- ---------------------------------------------------------------------
-- Antwoord geven
--  oefen  -> meteen juist/fout + juist antwoord + uitleg (antwoord ligt vast)
--  examen -> enkel "opgeslagen"; wijzigen kan tot indienen
-- ---------------------------------------------------------------------
create or replace function public.answer_question(p_attempt uuid, p_question uuid, p_option uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a       public.attempts := public._own_attempt(p_attempt);
  v_correct uuid;
  v_expl    text;
  v_is      boolean;
  v_prev    public.attempt_answers;
begin
  if v_a.kind <> 'test' then
    raise exception 'Geen test' using errcode = '22023';
  end if;
  if v_a.status <> 'bezig' then
    raise exception 'Deze test is al ingediend' using errcode = '22023';
  end if;
  if not exists (select 1 from public.attempt_questions
                 where attempt_id = p_attempt and question_id = p_question) then
    raise exception 'Vraag hoort niet bij deze test' using errcode = '22023';
  end if;
  if p_option is not null and not exists (
    select 1 from public.question_options where id = p_option and question_id = p_question
  ) then
    raise exception 'Ongeldig antwoord' using errcode = '22023';
  end if;

  v_a := public._touch_attempt(p_attempt);

  if v_a.mode = 'examen' then
    if v_a.time_used_s > v_a.time_limit_s + 15 then
      raise exception 'De tijd is om' using errcode = '22023';
    end if;
    if p_option is null then
      delete from public.attempt_answers where attempt_id = p_attempt and question_id = p_question;
    else
      insert into public.attempt_answers (attempt_id, question_id, selected_option_id)
      values (p_attempt, p_question, p_option)
      on conflict (attempt_id, question_id)
      do update set selected_option_id = excluded.selected_option_id, answered_at = now();
    end if;
    return jsonb_build_object('saved', true);
  end if;

  -- oefenmodus
  if public._locked_by_exam(v_a.user_id, p_question, p_attempt) then
    raise exception 'Deze vraag zit in een lopende examentest. Dien die eerst in of verwijder ze.'
      using errcode = '42501';
  end if;
  select * into v_prev from public.attempt_answers where attempt_id = p_attempt and question_id = p_question;
  select k.correct_option_id, k.explanation into v_correct, v_expl
  from public.question_keys k where k.question_id = p_question;

  if v_prev.attempt_id is not null then
    -- al beantwoord: antwoord ligt vast, geef dezelfde feedback terug
    return jsonb_build_object('saved', true, 'locked', true,
      'is_correct', v_prev.is_correct, 'selected_option_id', v_prev.selected_option_id,
      'correct_option_id', v_correct, 'explanation', v_expl);
  end if;
  if p_option is null then
    raise exception 'Kies een antwoord' using errcode = '22023';
  end if;

  v_is := (p_option = v_correct);
  insert into public.attempt_answers (attempt_id, question_id, selected_option_id, is_correct)
  values (p_attempt, p_question, p_option, v_is);
  perform public._record_test_result(v_a.user_id, p_question, v_is);

  return jsonb_build_object('saved', true, 'is_correct', v_is, 'selected_option_id', p_option,
                            'correct_option_id', v_correct, 'explanation', v_expl);
end $$;

create or replace function public.set_marked(p_attempt uuid, p_question uuid, p_marked boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_a public.attempts := public._own_attempt(p_attempt);
begin
  update public.attempt_questions set marked = coalesce(p_marked, false)
   where attempt_id = v_a.id and question_id = p_question;
end $$;

-- ---------------------------------------------------------------------
-- Indienen en nakijken (op de server)
-- ---------------------------------------------------------------------
create or replace function public.submit_attempt(p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a       public.attempts := public._own_attempt(p_attempt);
  v_total   int;
  v_correct int;
  v_score   numeric(5, 2);
  r         record;
begin
  if v_a.status = 'ingediend' then
    return jsonb_build_object('status', 'ingediend', 'score_pct', v_a.score_pct);
  end if;
  v_a := public._touch_attempt(p_attempt);

  if v_a.kind = 'test' and v_a.mode = 'examen' then
    for r in
      select aa.question_id, (aa.selected_option_id = k.correct_option_id) as ok
      from public.attempt_answers aa
      left join public.question_keys k on k.question_id = aa.question_id
      where aa.attempt_id = p_attempt and aa.selected_option_id is not null
    loop
      update public.attempt_answers set is_correct = coalesce(r.ok, false)
       where attempt_id = p_attempt and question_id = r.question_id;
      perform public._record_test_result(v_a.user_id, r.question_id, coalesce(r.ok, false));
    end loop;
  end if;

  select count(*) into v_total from public.attempt_questions where attempt_id = p_attempt;
  select count(*) into v_correct from public.attempt_answers
   where attempt_id = p_attempt and is_correct is true;
  v_score := case when v_total > 0 then round(v_correct * 100.0 / v_total, 2) else 0 end;

  update public.attempts
     set status = 'ingediend', submitted_at = now(),
         total = v_total, correct = v_correct, score_pct = v_score,
         passed = case when kind = 'test' then v_score >= pass_mark end,
         time_used_s = case when time_limit_s is not null then least(time_used_s, time_limit_s) else time_used_s end
   where id = p_attempt;

  return jsonb_build_object('status', 'ingediend', 'score_pct', v_score,
                            'correct', v_correct, 'total', v_total);
end $$;

-- Een onafgewerkte poging verwijderen.
create or replace function public.delete_attempt(p_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_a public.attempts := public._own_attempt(p_attempt);
begin
  if v_a.status <> 'bezig' then
    raise exception 'Enkel onafgewerkte pogingen kunnen verwijderd worden' using errcode = '22023';
  end if;
  delete from public.attempts where id = v_a.id;
end $$;

-- ---------------------------------------------------------------------
-- Flashcards
-- ---------------------------------------------------------------------
create or replace function public.flashcard_reveal(p_attempt uuid, p_question uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a public.attempts := public._own_attempt(p_attempt);
  v_k public.question_keys;
begin
  if v_a.kind <> 'flashcards' then
    raise exception 'Geen flashcardsessie' using errcode = '22023';
  end if;
  if not exists (select 1 from public.attempt_questions
                 where attempt_id = p_attempt and question_id = p_question) then
    raise exception 'Kaart hoort niet bij deze sessie' using errcode = '22023';
  end if;
  if public._locked_by_exam(v_a.user_id, p_question) then
    raise exception 'Deze vraag zit in een lopende examentest. Dien die eerst in of verwijder ze.'
      using errcode = '42501';
  end if;
  perform public._touch_attempt(p_attempt);
  select * into v_k from public.question_keys where question_id = p_question;
  return jsonb_build_object('correct_option_id', v_k.correct_option_id, 'explanation', v_k.explanation);
end $$;

create or replace function public.flashcard_grade(p_attempt uuid, p_question uuid, p_knew boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_a    public.attempts := public._own_attempt(p_attempt);
  v_left int;
begin
  if v_a.kind <> 'flashcards' then
    raise exception 'Geen flashcardsessie' using errcode = '22023';
  end if;
  if v_a.status <> 'bezig' then
    raise exception 'Sessie is al afgerond' using errcode = '22023';
  end if;
  if p_knew is null then
    raise exception 'Geef aan of je het wist' using errcode = '22023';
  end if;
  if not exists (select 1 from public.attempt_questions
                 where attempt_id = p_attempt and question_id = p_question and not done) then
    raise exception 'Kaart hoort niet bij deze sessie' using errcode = '22023';
  end if;
  perform public._touch_attempt(p_attempt);

  -- is_correct = resultaat bij de EERSTE keer; knew = laatste keer
  insert into public.attempt_answers (attempt_id, question_id, knew, is_correct)
  values (p_attempt, p_question, p_knew, p_knew)
  on conflict (attempt_id, question_id) do update set knew = excluded.knew, answered_at = now();
  perform public._record_flashcard(v_a.user_id, p_question, p_knew);

  if p_knew then
    update public.attempt_questions set done = true
     where attempt_id = p_attempt and question_id = p_question;
  else
    -- "wist ik niet": achteraan opnieuw in de sessie
    update public.attempt_questions
       set position = (select max(position) + 1 from public.attempt_questions where attempt_id = p_attempt)
     where attempt_id = p_attempt and question_id = p_question;
  end if;

  select count(*) into v_left from public.attempt_questions where attempt_id = p_attempt and not done;
  if v_left = 0 then
    perform public.submit_attempt(p_attempt);
  end if;
  return jsonb_build_object('remaining', v_left, 'finished', v_left = 0);
end $$;

-- ---------------------------------------------------------------------
-- Vragenbank: juist antwoord en uitleg van één vraag
-- ---------------------------------------------------------------------
create or replace function public.get_question_detail(p_question uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public._require_active();
  v_k   public.question_keys;
begin
  if not exists (select 1 from public.questions where id = p_question and status = 'actief') then
    raise exception 'Vraag niet gevonden' using errcode = 'P0002';
  end if;
  if public._locked_by_exam(v_uid, p_question) then
    raise exception 'Deze vraag zit in een lopende examentest. Dien die eerst in of verwijder ze.'
      using errcode = '42501';
  end if;
  select * into v_k from public.question_keys where question_id = p_question;
  return jsonb_build_object(
    'correct_option_id', v_k.correct_option_id,
    'explanation', v_k.explanation,
    'stats', (select to_jsonb(s) - 'user_id' from public.question_stats s
              where s.user_id = v_uid and s.question_id = p_question));
end $$;

-- Lijsten in de vragenbank: moeilijk, gemarkeerd, notities, fout
create or replace function public.my_question_ids(p_list text, p_subject uuid default null)
returns table (question_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  if p_list not in ('moeilijk', 'gemarkeerd', 'notities', 'fout') then
    raise exception 'Onbekende lijst' using errcode = '22023';
  end if;
  return query
  select q.id from public.questions q
  left join public.question_stats s on s.user_id = v_uid and s.question_id = q.id
  where q.status = 'actief'
    and (p_subject is null or q.subject_id = p_subject)
    and case p_list
      when 'gemarkeerd' then exists (select 1 from public.flags f where f.user_id = v_uid and f.question_id = q.id)
      when 'notities'   then exists (select 1 from public.notes n where n.user_id = v_uid and n.question_id = q.id)
      when 'fout'       then coalesce(s.times_wrong, 0) > 0 and coalesce(s.correct_streak, 0) < 2
      when 'moeilijk'   then coalesce(
                               (s.times_correct + s.times_wrong >= 2
                                and s.times_correct::numeric / (s.times_correct + s.times_wrong) < 0.5)
                               or (s.fc_unknown > 0 and s.fc_unknown >= s.fc_known), false)
    end;
end $$;

-- Zoeken in de vragenbank (per pagina). Geeft geen antwoorden terug.
-- p: { subject_id?, section_id?, list? ('moeilijk'|'gemarkeerd'|'notities'|'fout'), q?, offset?, limit? }
create or replace function public.search_questions(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_active();
  v_subject uuid := nullif(p->>'subject_id', '')::uuid;
  v_section uuid := nullif(p->>'section_id', '')::uuid;
  v_list    text := nullif(p->>'list', '');
  v_q       text := lower(btrim(coalesce(p->>'q', '')));
  v_offset  int  := coalesce((p->>'offset')::int, 0);
  v_limit   int  := coalesce((p->>'limit')::int, 25);
  v_result  jsonb;
begin
  if v_list is not null and v_list not in ('moeilijk', 'gemarkeerd', 'notities', 'fout') then
    raise exception 'Onbekende lijst' using errcode = '22023';
  end if;
  if char_length(v_q) > 200 or v_offset < 0 or v_limit not between 1 and 100 then
    raise exception 'Ongeldige zoekopdracht' using errcode = '22023';
  end if;

  with hits as (
    select q.id, q.subject_id, q.section_id, q.text, q.answer_confirmed, q.created_at
    from public.questions q
    where q.status = 'actief'
      and (v_subject is null or q.subject_id = v_subject)
      and (v_section is null or q.section_id = v_section)
      and (v_list is null or q.id in (select m.question_id from public.my_question_ids(v_list, v_subject) m))
      and (v_q = '' or strpos(lower(q.text), v_q) > 0
           or exists (select 1 from public.question_options o
                      where o.question_id = q.id and strpos(lower(o.text), v_q) > 0))
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'items', coalesce((
      select jsonb_agg(x) from (
        select h.id, h.text, h.answer_confirmed, h.subject_id, sub.code as subject_code,
               sec.name as section_name,
               exists (select 1 from public.question_images i where i.question_id = h.id) as has_image,
               exists (select 1 from public.flags f where f.user_id = v_uid and f.question_id = h.id) as flagged,
               exists (select 1 from public.notes n where n.user_id = v_uid and n.question_id = h.id) as has_note,
               coalesce(st.times_correct, 0) as times_correct, coalesce(st.times_wrong, 0) as times_wrong
        from hits h
        join public.subjects sub on sub.id = h.subject_id
        left join public.sections sec on sec.id = h.section_id
        left join public.question_stats st on st.user_id = v_uid and st.question_id = h.id
        order by sub.code, sec.sort_order nulls last, sec.name, h.created_at, h.id
        offset v_offset limit v_limit
      ) x), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

-- Aantallen per vak voor de persoonlijke lijsten (dashboard en vragenbank).
create or replace function public.my_list_counts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return coalesce((
    select jsonb_agg(x order by x.code) from (
      select sub.id as subject_id, sub.code, sub.name,
             count(*) filter (where coalesce(s.times_wrong, 0) > 0 and coalesce(s.correct_streak, 0) < 2) as fout,
             count(*) filter (where coalesce(
                 (s.times_correct + s.times_wrong >= 2
                  and s.times_correct::numeric / (s.times_correct + s.times_wrong) < 0.5)
                 or (s.fc_unknown > 0 and s.fc_unknown >= s.fc_known), false)) as moeilijk,
             count(*) filter (where exists (select 1 from public.flags f where f.user_id = v_uid and f.question_id = q.id)) as gemarkeerd,
             count(*) filter (where exists (select 1 from public.notes n where n.user_id = v_uid and n.question_id = q.id)) as notities
      from public.subjects sub
      join public.questions q on q.subject_id = sub.id and q.status = 'actief'
      left join public.question_stats s on s.user_id = v_uid and s.question_id = q.id
      where sub.active
      group by sub.id
    ) x
  ), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Profiel en voortgang
-- ---------------------------------------------------------------------
create or replace function public.update_my_profile(p_display_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  if p_display_name is not null and char_length(p_display_name) > 100 then
    raise exception 'Naam is te lang' using errcode = '22023';
  end if;
  update public.profiles set display_name = nullif(btrim(p_display_name), '') where id = v_uid;
end $$;

-- Voortgang van één vak resetten: statistieken van dat vak wissen en de
-- resetdatum bewaren (testgeschiedenis blijft bestaan).
create or replace function public.reset_progress(p_subject uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  if not exists (select 1 from public.subjects where id = p_subject) then
    raise exception 'Onbekend vak' using errcode = '22023';
  end if;
  delete from public.question_stats s
   using public.questions q
   where s.user_id = v_uid and s.question_id = q.id and q.subject_id = p_subject;
  insert into public.progress_resets (user_id, subject_id) values (v_uid, p_subject);
end $$;

-- Laatste reset per vak voor deze gebruiker (intern)
create or replace function public._last_reset(p_uid uuid, p_subject uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select coalesce(max(reset_at), '-infinity'::timestamptz)
  from public.progress_resets where user_id = p_uid and subject_id = p_subject;
$$;

-- ---------------------------------------------------------------------
-- Dashboard
-- ---------------------------------------------------------------------
create or replace function public.dashboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return jsonb_build_object(
    'week', (
      select jsonb_agg(jsonb_build_object(
               'day', d::date,
               'tests', (select count(*) from public.attempts a
                         where a.user_id = v_uid and a.kind = 'test' and a.status = 'ingediend'
                           and a.submitted_at >= (d at time zone 'Europe/Brussels')
                           and a.submitted_at < ((d + interval '1 day') at time zone 'Europe/Brussels')),
               'questions', (select count(*) from public.attempt_answers aa
                             join public.attempts a on a.id = aa.attempt_id
                             where a.user_id = v_uid
                               and aa.answered_at >= (d at time zone 'Europe/Brussels')
                               and aa.answered_at < ((d + interval '1 day') at time zone 'Europe/Brussels')))
             order by d)
      -- dagen in Belgische tijd (de databank draait in UTC)
      from generate_series(date_trunc('day', now() at time zone 'Europe/Brussels') - interval '6 days',
                           date_trunc('day', now() at time zone 'Europe/Brussels'), interval '1 day') d
    ),
    'overall', (
      select jsonb_build_object('avg_score', round(avg(a.score_pct), 1), 'tests', count(*))
      from public.attempts a
      where a.user_id = v_uid and a.kind = 'test' and a.status = 'ingediend'
        and (a.subject_id is null or a.submitted_at > public._last_reset(v_uid, a.subject_id))
    ),
    'subjects', (
      select coalesce(jsonb_agg(x order by x.code), '[]'::jsonb) from (
        select s.id, s.code, s.name, s.pass_mark,
               round(avg(a.score_pct), 1) as avg_score, count(a.id) as tests
        from public.subjects s
        left join public.attempts a on a.subject_id = s.id and a.user_id = v_uid
             and a.kind = 'test' and a.status = 'ingediend'
             and a.submitted_at > public._last_reset(v_uid, s.id)
        where s.active
        group by s.id
      ) x
    ),
    'problem_questions', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select q.id as question_id, left(q.text, 200) as text, sub.code as subject_code,
               s.times_correct, s.times_correct + s.times_wrong as attempts
        from public.question_stats s
        join public.questions q on q.id = s.question_id and q.status = 'actief'
        join public.subjects sub on sub.id = q.subject_id
        where s.user_id = v_uid and s.times_wrong > 0
        order by s.times_correct::numeric / (s.times_correct + s.times_wrong), s.times_wrong desc
        limit 10
      ) x
    ),
    'weak_sections', (
      select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select sec.id as section_id, sec.name, sub.code as subject_code, sub.name as subject_name,
               sum(s.times_correct + s.times_wrong) as answered,
               round(sum(s.times_correct) * 100.0 / nullif(sum(s.times_correct + s.times_wrong), 0), 1) as score_pct
        from public.question_stats s
        join public.questions q on q.id = s.question_id
        join public.sections sec on sec.id = q.section_id
        join public.subjects sub on sub.id = sec.subject_id
        where s.user_id = v_uid
        group by sec.id, sub.code, sub.name
        having sum(s.times_correct + s.times_wrong) > 0
        order by score_pct asc, answered desc
        limit 5
      ) x
    ),
    'saved', (
      select count(*) from public.attempts a where a.user_id = v_uid and a.status = 'bezig'
    )
  );
end $$;

-- ---------------------------------------------------------------------
-- Rapporten
-- ---------------------------------------------------------------------
create or replace function public.report_totals()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return jsonb_build_object(
    'tests', (select count(*) from public.attempts
              where user_id = v_uid and kind = 'test' and status = 'ingediend'),
    'unique_seen', (select count(*) from public.question_stats
                    where user_id = v_uid and last_seen is not null),
    'answers_total', (select count(*) from public.attempt_answers aa
                      join public.attempts a on a.id = aa.attempt_id
                      where a.user_id = v_uid and a.kind = 'test' and aa.selected_option_id is not null),
    'avg_score', (select round(avg(score_pct), 1) from public.attempts
                  where user_id = v_uid and kind = 'test' and status = 'ingediend'),
    'time_s', (select coalesce(sum(time_used_s), 0) from public.attempts where user_id = v_uid)
  );
end $$;

create or replace function public.report_progress()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return (
    select coalesce(jsonb_agg(x order by x.code), '[]'::jsonb) from (
      select s.id, s.code, s.name, s.pass_mark,
        (select count(*) from public.questions q where q.subject_id = s.id and q.status = 'actief') as total,
        (select count(*) from public.question_stats st join public.questions q on q.id = st.question_id
          where st.user_id = v_uid and q.subject_id = s.id and q.status = 'actief'
            and st.last_seen is not null) as seen,
        (select round(sum(st.times_correct) * 100.0 / nullif(sum(st.times_correct + st.times_wrong), 0), 1)
           from public.question_stats st join public.questions q on q.id = st.question_id
          where st.user_id = v_uid and q.subject_id = s.id) as answer_score,
        (select round(avg(a.score_pct), 1) from public.attempts a
          where a.user_id = v_uid and a.subject_id = s.id and a.kind = 'test' and a.status = 'ingediend'
            and a.submitted_at > public._last_reset(v_uid, s.id)) as test_score,
        nullif(public._last_reset(v_uid, s.id), '-infinity') as last_reset,
        (select coalesce(jsonb_agg(w), '[]'::jsonb) from (
            select sec.id as section_id, sec.name,
                   round(sum(st.times_correct) * 100.0 / nullif(sum(st.times_correct + st.times_wrong), 0), 1) as score_pct,
                   sum(st.times_correct + st.times_wrong) as answered
            from public.question_stats st
            join public.questions q on q.id = st.question_id
            join public.sections sec on sec.id = q.section_id
            where st.user_id = v_uid and sec.subject_id = s.id
            group by sec.id
            having sum(st.times_correct + st.times_wrong) > 0
            order by score_pct asc limit 3) w) as weak_sections
      from public.subjects s
      where s.active
    ) x
  );
end $$;

-- ---------------------------------------------------------------------
-- BEHEER (admin)
-- ---------------------------------------------------------------------

-- Vraag aanmaken of bewerken in één transactie.
-- p: { id?, subject_id, section_id?, topic?, text, status ('actief'|'inactief'|'onvolledig'),
--      answer_confirmed?, explanation?, options: [{id?, text}], correct_index? }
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
  return v_id;
exception
  when unique_violation then
    raise exception 'Er bestaat al een identieke vraag in dit vak' using errcode = '23505';
end $$;

-- Welke van deze vragen bestaan al (identiek na normalisatie)?
-- items: [{text, options:[text]}] -> [{index, question_id|null}]
create or replace function public.admin_check_duplicates(p_subject uuid, p_items jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 2000 then
    raise exception 'Ongeldige invoer' using errcode = '22023';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'index', t.ord - 1,
             'hash', h.hash,
             'question_id', (select q.id from public.questions q
                             where q.subject_id = p_subject and q.content_hash = h.hash))
           order by t.ord), '[]'::jsonb)
    from jsonb_array_elements(p_items) with ordinality t(item, ord)
    cross join lateral (
      select public._content_hash(
               t.item ->> 'text',
               coalesce(array(select jsonb_array_elements_text(t.item -> 'options')), '{}')) as hash
    ) h
  );
end $$;

-- Import bevestigen: voegt nieuwe vragen toe in één transactie.
-- Bestaande vragen (zelfde hash) worden NIET aangeraakt, zodat
-- statistieken bewaard blijven.
-- p: { subject_id, batch_id?, items: [{ id, section_name, section_order, topic?, text,
--      options:[text], correct_index|null, answer_confirmed, explanation?, images:[path], source_ref? }] }
create or replace function public.admin_import(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_admin();
  v_subject uuid;
  v_item    jsonb;
  v_ord     bigint;
  v_section uuid;
  v_hash    text;
  v_qid     uuid;
  v_texts   text[];
  v_ci      int;
  v_n       int;
  v_status  public.question_status;
  v_opt     uuid;
  v_correct uuid;
  v_results jsonb := '[]'::jsonb;
  v_img     text;
  v_imgord  int;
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
  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') > 2000 then
    raise exception 'Ongeldige lijst met vragen' using errcode = '22023';
  end if;

  for v_item, v_ord in select * from jsonb_array_elements(p -> 'items') with ordinality loop
    v_correct := null;
    select coalesce(array_agg(btrim(x) order by o), '{}') into v_texts
    from jsonb_array_elements_text(v_item -> 'options') with ordinality as t(x, o);
    v_n  := cardinality(v_texts);
    v_ci := nullif(v_item ->> 'correct_index', '')::int;
    if btrim(coalesce(v_item ->> 'text', '')) = '' or char_length(v_item ->> 'text') > 5000 or v_n > 5
       or exists (select 1 from unnest(v_texts) x where char_length(x) = 0 or char_length(x) > 2000)
       or (v_ci is not null and (v_ci < 0 or v_ci >= v_n)) then
      v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'ongeldig');
      continue;
    end if;
    v_hash := public._content_hash(v_item ->> 'text', v_texts);
    select id into v_qid from public.questions where subject_id = v_subject and content_hash = v_hash;
    if found then
      v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'bestaat_al', 'question_id', v_qid);
      continue;
    end if;

    -- onderdeel zoeken of aanmaken
    v_section := null;
    if nullif(btrim(coalesce(v_item ->> 'section_name', '')), '') is not null then
      insert into public.sections (subject_id, name, sort_order)
      values (v_subject, left(btrim(v_item ->> 'section_name'), 200), coalesce((v_item ->> 'section_order')::int, 0))
      on conflict (subject_id, name) do update set name = excluded.name
      returning id into v_section;
    end if;

    v_status := case when v_ci is not null and v_n >= 2 then 'actief' else 'onvolledig' end;
    v_qid := coalesce(nullif(v_item ->> 'id', '')::uuid, gen_random_uuid());
    insert into public.questions (id, subject_id, section_id, topic, text, status, answer_confirmed, content_hash, source_ref)
    values (v_qid, v_subject, v_section, nullif(left(btrim(coalesce(v_item ->> 'topic', '')), 100), ''),
            btrim(v_item ->> 'text'), v_status, coalesce((v_item ->> 'answer_confirmed')::boolean, true),
            v_hash, left(v_item ->> 'source_ref', 300));
    for i in 1 .. v_n loop
      insert into public.question_options (question_id, text, position)
      values (v_qid, v_texts[i], i - 1) returning id into v_opt;
      if v_ci = i - 1 then v_correct := v_opt; end if;
    end loop;
    insert into public.question_keys (question_id, correct_option_id, explanation)
    values (v_qid, v_correct, nullif(left(btrim(coalesce(v_item ->> 'explanation', '')), 5000), ''));

    v_imgord := 0;
    for v_img in select jsonb_array_elements_text(coalesce(v_item -> 'images', '[]'::jsonb)) loop
      if v_img not like v_qid::text || '/%' then
        raise exception 'Afbeeldingspad hoort niet bij de vraag' using errcode = '22023';
      end if;
      insert into public.question_images (question_id, storage_path, sort_order)
      values (v_qid, v_img, v_imgord);
      v_imgord := v_imgord + 1;
    end loop;

    v_results := v_results || jsonb_build_object('index', v_ord - 1, 'result', 'toegevoegd',
                                                 'question_id', v_qid, 'status', v_status);
  end loop;

  if nullif(p ->> 'batch_id', '') is not null then
    update public.import_batches
       set status = 'bevestigd', committed_at = now(),
           report = report || jsonb_build_object('commit', v_results)
     where id = (p ->> 'batch_id')::uuid;
  end if;
  return v_results;
end $$;

-- Volledige vragenbank als JSON-back-up
create or replace function public.admin_export()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  return jsonb_build_object(
    'exported_at', now(),
    'format', 'ppl-oefentool/1',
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
          'images', (select coalesce(jsonb_agg(i.storage_path order by i.sort_order), '[]'::jsonb)
                     from public.question_images i where i.question_id = q.id))
        order by q.created_at), '[]'::jsonb)
      from public.questions q left join public.question_keys k on k.question_id = q.id)
  );
end $$;

-- Volledige vraag voor de beheerder (inclusief antwoord)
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
      'images', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'path', i.storage_path) order by i.sort_order), '[]'::jsonb)
                 from public.question_images i where i.question_id = q.id))
    from public.questions q left join public.question_keys k on k.question_id = q.id
    where q.id = p_question
  );
end $$;

-- ---------------------------------------------------------------------
-- Uitvoerrechten: alles intrekken, dan enkel de publieke RPC's
-- openzetten voor ingelogde gebruikers. Interne _functies zijn niet
-- rechtstreeks aanroepbaar.
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function
  public.is_active(),
  public.is_admin(),
  public.count_available(jsonb),
  public.start_attempt(jsonb),
  public.get_attempt(uuid),
  public.attempt_heartbeat(uuid, integer),
  public.answer_question(uuid, uuid, uuid),
  public.set_marked(uuid, uuid, boolean),
  public.submit_attempt(uuid),
  public.delete_attempt(uuid),
  public.flashcard_reveal(uuid, uuid),
  public.flashcard_grade(uuid, uuid, boolean),
  public.get_question_detail(uuid),
  public.my_question_ids(text, uuid),
  public.my_list_counts(),
  public.search_questions(jsonb),
  public.update_my_profile(text),
  public.reset_progress(uuid),
  public.dashboard(),
  public.report_totals(),
  public.report_progress(),
  public.admin_save_question(jsonb),
  public.admin_check_duplicates(uuid, jsonb),
  public.admin_import(jsonb),
  public.admin_export(),
  public.admin_get_question(uuid)
to authenticated;
