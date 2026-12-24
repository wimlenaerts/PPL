-- =====================================================================
-- Fase 3: antwoorden in elke volgorde
--  * de antwoorden worden per vraag door elkaar gezet bij het starten van
--    een oefensessie of examen (dat gebeurde al), behalve als de vraag
--    "vaste volgorde" heeft: dan blijft de volgorde A, B, C, ...
--  * bewaard en vergeleken wordt altijd de interne code van het gekozen
--    antwoord, nooit de letter op het scherm (dat was al zo)
--  * de volgorde ligt vast per sessie (attempt_questions.option_order),
--    dus ook bij het nakijken blijft ze gelijk
-- Fase 5: na het antwoord ook extra uitleg, bron en vraagcode tonen.
-- =====================================================================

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
         array(select o.id from public.question_options o
                where o.question_id = t.qid
                order by case when (select q.fixed_order from public.questions q where q.id = t.qid)
                              then o.position::double precision else random() end, o.position)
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
                            then k.explanation end,
        'extra_explanation', case when v_done or (v_practice and aa.question_id is not null)
                                 or (v_fc and aa.question_id is not null)
                            then k.extra_explanation end,
        'question_code', q.question_code,
        'source', q.source,
        'source_detail', q.source_detail,
        'fixed_order', q.fixed_order
      ) order by aq.position), '[]'::jsonb)
  ) into v_result
  from public.attempt_questions aq
  join public.questions q on q.id = aq.question_id
  left join public.attempt_answers aa on aa.attempt_id = aq.attempt_id and aa.question_id = aq.question_id
  left join public.question_keys k on k.question_id = q.id
  where aq.attempt_id = p_attempt;

  return v_result;
end $$;

