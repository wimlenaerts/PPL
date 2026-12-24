-- =====================================================================
-- Fase 4: leerpad
--  * elk vak is een route; de thema's zijn etappes; een thema met minder
--    dan 4 vragen gaat in een gemengde etappe
--  * lessen van ongeveer 8 vragen; een foute vraag komt later in dezelfde
--    les terug tot ze juist is; een etappetest is gehaald bij 80 %
--  * slim herhalen: niveau 0-5 per vraag en gebruiker (juist +1, fout -2),
--    herhalen na 1, 3, 7, 14 en 30 dagen
--  * startniveau uit de bestaande resultaten (hoogstens 2), die enkel
--    gelezen worden
--  * punten, dagdoel en reeks (Europe/Brussels; één gemiste dag per week
--    breekt de reeks niet)
--  * alles apart van oefensessies en examens: de examenscore blijft zuiver
--  * vooruitgang wordt na elke vraag bewaard (verder op een ander toestel)
-- Beveiliging: gebruikers zien enkel hun eigen rijen (RLS); schrijven kan
-- enkel via de functies hieronder.
-- =====================================================================

create table if not exists public.learn_settings (
  user_id    uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  daily_goal integer not null default 50 check (daily_goal between 10 and 1000),
  ai_app     text not null default 'claude' check (ai_app in ('claude', 'claude_app', 'chatgpt', 'andere')),
  ai_url     text check (ai_url is null or (ai_url ~ '^https://[^\s<>"]+$' and char_length(ai_url) <= 300)),
  updated_at timestamptz not null default now()
);

create table if not exists public.learn_items (
  user_id     uuid not null references public.profiles (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  level       smallint not null default 0 check (level between 0 and 5),
  due_on      date not null,
  seen        integer not null default 0,
  correct     integer not null default 0,
  wrong       integer not null default 0,
  last_seen   timestamptz,
  seeded      boolean not null default false,
  primary key (user_id, question_id)
);
create index if not exists learn_items_due_idx on public.learn_items (user_id, due_on);

create table if not exists public.learn_lessons (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  subject_id    uuid references public.subjects (id) on delete cascade,
  stage_key     text,
  kind          text not null check (kind in ('les', 'test', 'herhaling')),
  questions     uuid[] not null,
  option_orders jsonb not null default '{}'::jsonb,
  queue         uuid[] not null,
  first_try     jsonb not null default '{}'::jsonb,
  points        integer not null default 0,
  status        text not null default 'bezig' check (status in ('bezig', 'klaar')),
  score_pct     numeric(5, 2),
  passed        boolean,
  started_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  finished_at   timestamptz
);
create index if not exists learn_lessons_user_idx on public.learn_lessons (user_id, status);

create table if not exists public.learn_answers (
  id          bigserial primary key,
  lesson_id   uuid not null references public.learn_lessons (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  option_id   uuid references public.question_options (id) on delete set null,
  is_correct  boolean not null,
  answered_at timestamptz not null default now()
);
create index if not exists learn_answers_user_idx on public.learn_answers (user_id, answered_at);

create table if not exists public.learn_days (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day     date not null,
  points  integer not null default 0,
  answers integer not null default 0,
  correct integer not null default 0,
  primary key (user_id, day)
);

create table if not exists public.learn_stages_passed (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  stage_key  text not null,
  score_pct  numeric(5, 2) not null,
  passed_at  timestamptz not null default now(),
  primary key (user_id, subject_id, stage_key)
);

do $$
declare t text;
begin
  foreach t in array array['learn_settings', 'learn_items', 'learn_lessons', 'learn_answers', 'learn_days', 'learn_stages_passed'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (user_id = auth.uid())', t || '_own_select', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- hulpfuncties
-- ---------------------------------------------------------------------
create or replace function public._learn_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Europe/Brussels')::date;
$$;

create or replace function public._learn_interval(p_level int)
returns int language sql immutable set search_path = '' as $$
  select (array[0, 1, 3, 7, 14, 30])[least(greatest(p_level, 0), 5) + 1];
$$;

-- Etappes van een vak: per thema; thema's met minder dan 4 vragen samen
-- in "Gemengd". Volgorde: zoals de vraagcodes.
create or replace function public._learn_stages(p_subject uuid)
returns table (stage_key text, stage_name text, sort_key text, question_ids uuid[])
language sql stable security definer set search_path = '' as $$
  with q as (
    select q.id, coalesce(nullif(btrim(q.topic), ''), 'Overige') as topic,
           coalesce(q.question_code, '~') || to_char(q.created_at, 'YYYYMMDDHH24MISSUS') as k
    from public.questions q
    where q.subject_id = p_subject and q.status = 'actief'
  ), t as (
    select topic, count(*) as n from q group by topic
  ), g as (
    select case when t.n < 4 then 'Gemengd' else q.topic end as stage, q.id, q.k
    from q join t on t.topic = q.topic
  )
  select stage, stage, min(k), array_agg(id order by k)
  from g group by stage
  order by case when stage = 'Gemengd' then 1 else 0 end, min(k);
$$;

-- Leerpad-items aanmaken uit de bestaande resultaten (die enkel gelezen worden)
create or replace function public._learn_seed(p_uid uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.learn_items (user_id, question_id, level, due_on, seen, correct, wrong, last_seen, seeded)
  select s.user_id, s.question_id,
         least(2, greatest(0, s.correct_streak)),
         coalesce((s.last_seen at time zone 'Europe/Brussels')::date, public._learn_today())
           + public._learn_interval(least(2, greatest(0, s.correct_streak))),
         s.times_correct + s.times_wrong, s.times_correct, s.times_wrong, s.last_seen, true
  from public.question_stats s
  join public.questions q on q.id = s.question_id
  where s.user_id = p_uid and s.times_correct + s.times_wrong > 0
  on conflict (user_id, question_id) do nothing;
$$;

-- Reeks: dagen waarop het dagdoel gehaald werd. Vandaag telt mee zodra het
-- doel gehaald is; één gemiste dag per 7 dagen breekt de reeks niet.
create or replace function public._learn_streak(p_uid uuid, p_goal int)
returns int language plpgsql stable security definer set search_path = '' as $$
declare
  v_day    date := public._learn_today();
  v_streak int := 0;
  v_gap    date := null;
  v_ok     boolean;
  i        int;
begin
  if not exists (select 1 from public.learn_days where user_id = p_uid and day = v_day and points >= p_goal) then
    v_day := v_day - 1;
  end if;
  for i in 1 .. 3650 loop
    select exists (select 1 from public.learn_days where user_id = p_uid and day = v_day and points >= p_goal) into v_ok;
    if v_ok then
      v_streak := v_streak + 1;
    elsif v_streak > 0 and (v_gap is null or v_gap - v_day >= 7)
          and exists (select 1 from public.learn_days where user_id = p_uid and day = v_day - 1 and points >= p_goal) then
      v_gap := v_day;
    else
      exit;
    end if;
    v_day := v_day - 1;
  end loop;
  return v_streak;
end $$;

create or replace function public._learn_goal(p_uid uuid)
returns int language sql stable security definer set search_path = '' as $$
  select coalesce((select daily_goal from public.learn_settings where user_id = p_uid), 50);
$$;

create or replace function public._learn_option_order(p_qid uuid)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(o.id order by case when q.fixed_order then o.position::double precision else random() end, o.position), '[]'::jsonb)
  from public.question_options o join public.questions q on q.id = o.question_id
  where o.question_id = p_qid;
$$;

-- ---------------------------------------------------------------------
-- Instellingen (dagdoel, AI-app)
-- ---------------------------------------------------------------------
create or replace function public.learn_get_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public._require_active();
begin
  return coalesce((select jsonb_build_object('daily_goal', s.daily_goal, 'ai_app', s.ai_app, 'ai_url', s.ai_url)
                   from public.learn_settings s where s.user_id = v_uid),
                  jsonb_build_object('daily_goal', 50, 'ai_app', 'claude', 'ai_url', null));
end $$;

create or replace function public.learn_save_settings(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := public._require_active();
  v_goal int;
  v_app  text;
  v_url  text;
begin
  begin
    v_goal := nullif(p ->> 'daily_goal', '')::int;
    v_app  := nullif(p ->> 'ai_app', '');
    v_url  := nullif(btrim(coalesce(p ->> 'ai_url', '')), '');
  exception when others then
    raise exception 'Ongeldige instellingen' using errcode = '22023';
  end;
  insert into public.learn_settings (user_id) values (v_uid) on conflict (user_id) do nothing;
  update public.learn_settings set
    daily_goal = coalesce(v_goal, daily_goal),
    ai_app = coalesce(v_app, ai_app),
    ai_url = case when p ? 'ai_url' then v_url else ai_url end,
    updated_at = now()
  where user_id = v_uid;
  return public.learn_get_settings();
end $$;

-- ---------------------------------------------------------------------
-- Overzicht: alle vakken, of de etappes van één vak
-- ---------------------------------------------------------------------
create or replace function public.learn_overview(p_subject uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid   uuid := public._require_active();
  v_today date := public._learn_today();
  v_goal  int;
  v_res   jsonb;
begin
  perform public._learn_seed(v_uid);
  v_goal := public._learn_goal(v_uid);
  v_res := jsonb_build_object(
    'today', v_today,
    'daily_goal', v_goal,
    'points_today', coalesce((select points from public.learn_days where user_id = v_uid and day = v_today), 0),
    'streak', public._learn_streak(v_uid, v_goal),
    'week', coalesce((select jsonb_agg(jsonb_build_object('day', d::date,
                'points', coalesce((select points from public.learn_days where user_id = v_uid and day = d::date), 0)) order by d)
              from generate_series(v_today - 6, v_today, interval '1 day') d), '[]'::jsonb),
    'due_total', (select count(*) from public.learn_items i join public.questions q on q.id = i.question_id
                  join public.subjects s on s.id = q.subject_id
                  where i.user_id = v_uid and i.due_on <= v_today and q.status = 'actief' and s.active),
    'open_lessons', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'subject_id', l.subject_id,
                       'stage_key', l.stage_key, 'left', cardinality(l.queue), 'total', cardinality(l.questions)) order by l.updated_at desc)
                     from public.learn_lessons l where l.user_id = v_uid and l.status = 'bezig'), '[]'::jsonb));

  if p_subject is null then
    v_res := v_res || jsonb_build_object('subjects', coalesce((
      select jsonb_agg(x order by (x ->> 'sort')::int, (x ->> 'code')::int) from (
        select jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name, 'sort', s.sort_order,
          'total', count(q.id),
          'seen', count(i.question_id) filter (where i.seen > 0),
          'mastered', count(i.question_id) filter (where i.level >= 4),
          'due', count(i.question_id) filter (where i.due_on <= v_today)) as x
        from public.subjects s
        join public.questions q on q.subject_id = s.id and q.status = 'actief'
        left join public.learn_items i on i.question_id = q.id and i.user_id = v_uid
        where s.active
        group by s.id) t), '[]'::jsonb));
  else
    if not exists (select 1 from public.subjects where id = p_subject and active) then
      raise exception 'Onbekend vak' using errcode = '22023';
    end if;
    v_res := v_res || jsonb_build_object(
      'subject', (select jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name) from public.subjects s where s.id = p_subject),
      'stages', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', st.stage_key, 'name', st.stage_name,
          'total', cardinality(st.question_ids),
          'lessons', ceil(cardinality(st.question_ids) / 8.0)::int,
          'seen', (select count(*) from public.learn_items i where i.user_id = v_uid and i.question_id = any (st.question_ids) and i.seen > 0),
          'mastered', (select count(*) from public.learn_items i where i.user_id = v_uid and i.question_id = any (st.question_ids) and i.level >= 4),
          'due', (select count(*) from public.learn_items i where i.user_id = v_uid and i.question_id = any (st.question_ids) and i.due_on <= v_today),
          'avg_level', (select round(coalesce(sum(i.level), 0)::numeric / cardinality(st.question_ids), 2)
                        from public.learn_items i where i.user_id = v_uid and i.question_id = any (st.question_ids)),
          'passed', (select jsonb_build_object('score_pct', p.score_pct, 'passed_at', p.passed_at) from public.learn_stages_passed p
                     where p.user_id = v_uid and p.subject_id = p_subject and p.stage_key = st.stage_key),
          'topics', (select coalesce(jsonb_agg(distinct coalesce(nullif(btrim(q.topic), ''), 'Overige')), '[]'::jsonb)
                     from public.questions q where q.id = any (st.question_ids))
        ) order by st.sort_key)
        from public._learn_stages(p_subject) st), '[]'::jsonb));
  end if;
  return v_res;
end $$;

-- ---------------------------------------------------------------------
-- Les starten (of de lopende les hervatten)
-- p = {kind: les|test|herhaling, subject_id, stage_key}
-- ---------------------------------------------------------------------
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

  foreach v_q in array v_ids loop
    v_orders := v_orders || jsonb_build_object(v_q::text, public._learn_option_order(v_q));
  end loop;
  insert into public.learn_lessons (user_id, subject_id, stage_key, kind, questions, option_orders, queue)
  values (v_uid, v_subject, v_stage, v_kind, v_ids, v_orders, v_ids)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public._own_lesson(p_lesson uuid)
returns public.learn_lessons language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := public._require_active();
  v_l   public.learn_lessons;
begin
  select * into v_l from public.learn_lessons where id = p_lesson and user_id = v_uid;
  if v_l.id is null then
    raise exception 'Les niet gevonden' using errcode = 'P0002';
  end if;
  return v_l;
end $$;

-- ---------------------------------------------------------------------
-- Les ophalen: huidige vraag (zonder antwoord) en voortgang
-- ---------------------------------------------------------------------
create or replace function public.learn_get(p_lesson uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_l   public.learn_lessons := public._own_lesson(p_lesson);
  v_q   uuid;
  v_res jsonb;
begin
  -- vragen die intussen verdwenen of verborgen zijn, overslaan
  while v_l.status = 'bezig' and cardinality(v_l.queue) > 0
        and not exists (select 1 from public.questions where id = v_l.queue[1] and status = 'actief') loop
    update public.learn_lessons set queue = queue[2:], updated_at = now() where id = p_lesson returning * into v_l;
  end loop;
  if v_l.status = 'bezig' and cardinality(v_l.queue) = 0 then
    update public.learn_lessons set status = 'klaar', finished_at = now() where id = p_lesson returning * into v_l;
  end if;
  v_q := v_l.queue[1];
  v_res := jsonb_build_object(
    'id', v_l.id, 'kind', v_l.kind, 'status', v_l.status, 'subject_id', v_l.subject_id, 'stage_key', v_l.stage_key,
    'subject_name', (select s.name from public.subjects s where s.id = v_l.subject_id),
    'total', cardinality(v_l.questions),
    'done', cardinality(v_l.questions) - (select count(distinct x) from unnest(v_l.queue) x),
    'left', cardinality(v_l.queue),
    'points', v_l.points, 'score_pct', v_l.score_pct, 'passed', v_l.passed,
    'first_try_correct', (select count(*) from jsonb_each(v_l.first_try) e where e.value = 'true'::jsonb),
    'retry', v_q is not null and v_l.first_try ? v_q::text);
  if v_q is not null and v_l.status = 'bezig' then
    v_res := v_res || jsonb_build_object('question', (
      select jsonb_build_object('question_id', q.id, 'text', q.text, 'topic', q.topic, 'answer_confirmed', q.answer_confirmed,
        'subject_name', s.name,
        'options', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text)
                      order by array_position(array(select (jsonb_array_elements_text(v_l.option_orders -> q.id::text))::uuid), o.id) nulls last, o.position), '[]'::jsonb)
                    from public.question_options o where o.question_id = q.id),
        'images', (select coalesce(jsonb_agg(i.storage_path order by i.sort_order), '[]'::jsonb)
                   from public.question_images i where i.question_id = q.id),
        'level', (select i.level from public.learn_items i where i.user_id = v_l.user_id and i.question_id = q.id))
      from public.questions q join public.subjects s on s.id = q.subject_id where q.id = v_q));
  end if;
  return v_res;
end $$;

-- ---------------------------------------------------------------------
-- Antwoord geven: na elke vraag bewaard
-- ---------------------------------------------------------------------
create or replace function public.learn_answer(p_lesson uuid, p_question uuid, p_option uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_l       public.learn_lessons := public._own_lesson(p_lesson);
  v_uid     uuid := v_l.user_id;
  v_today   date := public._learn_today();
  v_key     public.question_keys;
  v_ok      boolean;
  v_first   boolean;
  v_pts     int := 0;
  v_level   int;
  v_finish  boolean := false;
  v_score   numeric;
  v_passed  boolean;
  v_q       public.questions;
begin
  if v_l.status <> 'bezig' then
    raise exception 'Deze les is al afgerond' using errcode = '22023';
  end if;
  if v_l.queue[1] is distinct from p_question then
    raise exception 'Dit is niet de huidige vraag (misschien verder gegaan op een ander toestel). Herlaad de les.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.question_options where id = p_option and question_id = p_question) then
    raise exception 'Ongeldig antwoord' using errcode = '22023';
  end if;
  select * into v_key from public.question_keys where question_id = p_question;
  select * into v_q from public.questions where id = p_question;
  v_ok := v_key.correct_option_id = p_option;
  v_first := not (v_l.first_try ? p_question::text);

  insert into public.learn_answers (lesson_id, user_id, question_id, option_id, is_correct)
  values (p_lesson, v_uid, p_question, p_option, v_ok);

  -- niveau en volgende herhaling
  insert into public.learn_items (user_id, question_id, level, due_on)
  values (v_uid, p_question, 0, v_today) on conflict (user_id, question_id) do nothing;
  update public.learn_items set
    level = case when v_ok then least(5, level + 1) else greatest(0, level - 2) end,
    seen = seen + 1,
    correct = correct + (v_ok)::int,
    wrong = wrong + (not v_ok)::int,
    last_seen = now(),
    due_on = v_today + public._learn_interval(case when v_ok then least(5, level + 1) else greatest(0, level - 2) end)
  where user_id = v_uid and question_id = p_question
  returning level into v_level;

  -- punten: 10 voor juist bij de eerste poging, 5 voor juist bij een nieuwe poging
  v_pts := case when v_ok and v_first then 10 when v_ok then 5 else 0 end;

  update public.learn_lessons set
    first_try = case when v_first then first_try || jsonb_build_object(p_question::text, v_ok) else first_try end,
    queue = case when not v_ok and kind <> 'test' then queue[2:] || p_question else queue[2:] end,
    points = points + v_pts,
    updated_at = now()
  where id = p_lesson returning * into v_l;

  if cardinality(v_l.queue) = 0 then
    v_finish := true;
    v_score := round(100.0 * (select count(*) from jsonb_each(v_l.first_try) e where e.value = 'true'::jsonb)
                     / greatest(cardinality(v_l.questions), 1), 2);
    v_passed := case when v_l.kind = 'test' then v_score >= 80 end;
    v_pts := v_pts + 10; -- les afgerond
    update public.learn_lessons set status = 'klaar', finished_at = now(), score_pct = v_score, passed = v_passed,
           points = points + 10
     where id = p_lesson returning * into v_l;
    if v_passed then
      insert into public.learn_stages_passed (user_id, subject_id, stage_key, score_pct)
      values (v_uid, v_l.subject_id, v_l.stage_key, v_score)
      on conflict (user_id, subject_id, stage_key) do update
        set score_pct = greatest(public.learn_stages_passed.score_pct, excluded.score_pct), passed_at = now();
    end if;
  end if;

  insert into public.learn_days (user_id, day, points, answers, correct)
  values (v_uid, v_today, v_pts, 1, (v_ok)::int)
  on conflict (user_id, day) do update set
    points = public.learn_days.points + excluded.points,
    answers = public.learn_days.answers + 1,
    correct = public.learn_days.correct + excluded.correct;

  return jsonb_build_object(
    'is_correct', v_ok, 'correct_option_id', v_key.correct_option_id,
    'explanation', v_key.explanation, 'extra_explanation', v_key.extra_explanation,
    'question_code', v_q.question_code, 'source', v_q.source, 'source_detail', v_q.source_detail,
    'topic', v_q.topic, 'answer_confirmed', v_q.answer_confirmed,
    'level', v_level, 'points', v_pts, 'requeued', not v_ok and v_l.kind <> 'test' and not v_finish,
    'finished', v_finish, 'score_pct', v_score, 'passed', v_passed, 'lesson_points', v_l.points,
    'points_today', (select points from public.learn_days where user_id = v_uid and day = v_today),
    'daily_goal', public._learn_goal(v_uid));
end $$;

-- les stoppen (de vooruitgang per vraag blijft bewaard)
create or replace function public.learn_abandon(p_lesson uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_l public.learn_lessons := public._own_lesson(p_lesson);
begin
  update public.learn_lessons set status = 'klaar', finished_at = now() where id = v_l.id and status = 'bezig';
end $$;

-- ---------------------------------------------------------------------
-- De import telt ook het leerpad mee bij zijn veiligheidscontrole
-- ---------------------------------------------------------------------
create or replace function public._result_counts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object(
    'gebruikers',            (select count(*) from public.profiles),
    'sessies',               (select count(*) from public.attempts),
    'vragen_in_sessies',     (select count(*) from public.attempt_questions),
    'antwoorden',            (select count(*) from public.attempt_answers),
    'antwoorden_met_keuze',  (select count(*) from public.attempt_answers where selected_option_id is not null),
    'statistieken',          (select count(*) from public.question_stats),
    'vlaggen',               (select count(*) from public.flags),
    'notities',              (select count(*) from public.notes),
    'meldingen',             (select count(*) from public.question_reports),
    'leerpad_items',         (select count(*) from public.learn_items),
    'leerpad_antwoorden',    (select count(*) from public.learn_answers),
    'leerpad_dagen',         (select count(*) from public.learn_days));
end $$;

-- ---------------------------------------------------------------------
-- Uitvoerrechten
-- ---------------------------------------------------------------------
revoke execute on function public._learn_today(), public._learn_interval(int), public._learn_stages(uuid),
  public._learn_seed(uuid), public._learn_streak(uuid, int), public._learn_goal(uuid),
  public._learn_option_order(uuid), public._own_lesson(uuid), public._result_counts()
  from public, anon, authenticated;
revoke execute on function public.learn_get_settings(), public.learn_save_settings(jsonb),
  public.learn_overview(uuid), public.learn_start(jsonb), public.learn_get(uuid),
  public.learn_answer(uuid, uuid, uuid), public.learn_abandon(uuid) from public, anon;
grant execute on function public.learn_get_settings(), public.learn_save_settings(jsonb),
  public.learn_overview(uuid), public.learn_start(jsonb), public.learn_get(uuid),
  public.learn_answer(uuid, uuid, uuid), public.learn_abandon(uuid) to authenticated;
