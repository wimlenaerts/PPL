-- =====================================================================
-- Statistieken per vraag over alle gebruikers samen (anoniem: enkel totalen)
--  * _community_stats(): per vraag het totaal aantal juiste en foute
--    antwoorden (tests, flashcards en leerpad) en het aantal gebruikers.
--  * _community_hard(): vragen die voor de groep moeilijk zijn.
--  * question_stats_summary(): eigen tellingen en, vanaf 3 gebruikers,
--    de totalen van iedereen. Nooit wie welk antwoord gaf.
--  * Nieuwe keuze bij een test: 'moeilijk_iedereen'.
--  * Leerpad: af en toe (ongeveer de helft van de lessen) één extra vraag
--    die voor de groep moeilijk is.
-- Alleen aanvullend: geen tabellen of kolommen gewijzigd.
-- =====================================================================

create or replace function public._community_stats()
returns table (question_id uuid, correct bigint, wrong bigint, users bigint)
language sql stable security definer set search_path = '' as $$
  select x.question_id, sum(x.c)::bigint, sum(x.w)::bigint, count(distinct x.user_id)::bigint
  from (
    select s.question_id, s.user_id, s.times_correct::bigint as c, s.times_wrong::bigint as w
      from public.question_stats s where s.times_correct + s.times_wrong > 0
    union all
    select i.question_id, i.user_id, i.correct::bigint, i.wrong::bigint
      from public.learn_items i where i.correct + i.wrong > 0
  ) x
  group by x.question_id
$$;

-- moeilijk voor de groep: minstens 4 antwoorden van minstens 2 gebruikers,
-- en minstens 40 % fout
create or replace function public._community_hard()
returns table (question_id uuid, wrong_pct numeric)
language sql stable security definer set search_path = '' as $$
  select c.question_id, round(100.0 * c.wrong / (c.correct + c.wrong), 1)
  from public._community_stats() c
  where c.correct + c.wrong >= 4 and c.users >= 2
    and c.wrong::numeric / (c.correct + c.wrong) >= 0.4
$$;

create or replace function public.question_stats_summary(p_question uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public._require_active();
  v_mc  bigint; v_mw bigint;
  v_c   record;
begin
  if not exists (select 1 from public.questions where id = p_question and (status = 'actief' or public.is_admin())) then
    raise exception 'Vraag niet gevonden' using errcode = 'P0002';
  end if;
  select coalesce(sum(c), 0), coalesce(sum(w), 0) into v_mc, v_mw from (
    select times_correct::bigint c, times_wrong::bigint w from public.question_stats where user_id = v_uid and question_id = p_question
    union all
    select correct::bigint, wrong::bigint from public.learn_items where user_id = v_uid and question_id = p_question
  ) m;
  select * into v_c from public._community_stats() s where s.question_id = p_question;
  return jsonb_build_object(
    'mine', jsonb_build_object('correct', v_mc, 'wrong', v_mw),
    'all', case when v_c.users >= 3 and v_c.correct + v_c.wrong >= 5
                then jsonb_build_object('correct', v_c.correct, 'wrong', v_c.wrong, 'users', v_c.users)
           end,
    'hard', exists (select 1 from public._community_hard() h where h.question_id = p_question)
  );
end $$;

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
  if v_selection not in ('alle', 'nieuw', 'fout', 'gemarkeerd', 'moeilijk', 'moeilijk_iedereen') then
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
          when 'moeilijk_iedereen' then exists (select 1 from public._community_hard() h where h.question_id = q.id)
        end
    -- vragen uit een lopend examen niet in een oefentest/flashcards stoppen
    and (v_kind = 'test' and v_mode = 'examen' or not public._locked_by_exam(p_uid, q.id));
end $$;

create or replace function public.learn_start(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := public._require_active();
  v_kind    text := p ->> 'kind';
  v_subject uuid;
  v_stage   text := nullif(p ->> 'stage_key', '');
  v_today   date := public._learn_today();
  v_pool    uuid[];
  v_ids     uuid[];
  v_orders  jsonb := '{}'::jsonb;
  v_id      uuid;
  v_q       uuid;
begin
  begin
    v_subject := nullif(p ->> 'subject_id', '')::uuid;
  exception when others then
    raise exception 'Ongeldig vak' using errcode = '22023';
  end;
  if v_kind not in ('les', 'test', 'herhaling') then
    raise exception 'Ongeldige soort les' using errcode = '22023';
  end if;
  if v_kind <> 'herhaling' and (v_subject is null or v_stage is null) then
    raise exception 'Kies een vak en een etappe' using errcode = '22023';
  end if;
  perform public._learn_seed(v_uid);

  -- lopende les met dezelfde keuze hervatten
  select id into v_id from public.learn_lessons
   where user_id = v_uid and status = 'bezig' and kind = v_kind
     and subject_id is not distinct from v_subject and stage_key is not distinct from v_stage
   order by updated_at desc limit 1;
  if v_id is not null then
    return v_id;
  end if;

  if v_kind = 'herhaling' then
    v_ids := array(select i.question_id from public.learn_items i
                   join public.questions q on q.id = i.question_id
                   join public.subjects s on s.id = q.subject_id
                   where i.user_id = v_uid and i.due_on <= v_today and q.status = 'actief' and s.active
                     and (v_subject is null or q.subject_id = v_subject)
                   order by i.due_on, i.level, random() limit 15);
    if coalesce(cardinality(v_ids), 0) = 0 then
      raise exception 'Vandaag is er niets te herhalen. Goed bezig!' using errcode = 'P0002';
    end if;
  else
    select question_ids into v_pool from public._learn_stages(v_subject) where stage_key = v_stage;
    if coalesce(cardinality(v_pool), 0) = 0 then
      raise exception 'Deze etappe heeft (nog) geen vragen' using errcode = 'P0002';
    end if;
    if v_kind = 'test' then
      v_ids := array(select x from unnest(v_pool) x order by random() limit 10);
    else
      -- eerst nieuwe vragen (in volgorde), dan de zwakste
      v_ids := array(
        select x from unnest(v_pool) with ordinality t(x, ord)
        left join public.learn_items i on i.user_id = v_uid and i.question_id = t.x
        order by (coalesce(i.seen, 0) > 0), coalesce(i.level, 0), i.due_on nulls first, t.ord
        limit 8);
    end if;
  end if;

  -- af en toe een vraag die voor veel gebruikers moeilijk is (niet in een etappetest)
  if v_kind <> 'test' then
    select h.question_id into v_q
      from public._community_hard() h
      join public.questions q on q.id = h.question_id
      join public.subjects s on s.id = q.subject_id and s.active
     where q.status = 'actief'
       and (v_subject is null or q.subject_id = v_subject)
       and not (h.question_id = any (v_ids))
     order by random() limit 1;
    if v_q is not null and random() < 0.5 then
      v_ids := v_ids || v_q;
    end if;
  end if;

  foreach v_q in array v_ids loop
    v_orders := v_orders || jsonb_build_object(v_q::text, public._learn_option_order(v_q));
  end loop;
  insert into public.learn_lessons (user_id, subject_id, stage_key, kind, questions, option_orders, queue)
  values (v_uid, v_subject, v_stage, v_kind, v_ids, v_orders, v_ids)
  returning id into v_id;
  return v_id;
end $$;

revoke all on function public._community_stats() from public, anon, authenticated;
revoke all on function public._community_hard() from public, anon, authenticated;
revoke all on function public.question_stats_summary(uuid) from public, anon;
grant execute on function public.question_stats_summary(uuid) to authenticated;
