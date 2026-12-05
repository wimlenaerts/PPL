-- =====================================================================
-- PPL-oefentool: schema
-- Alle tabellen in het schema public. RLS staat aan op ELKE tabel
-- (zie 20261205000002_rls.sql). Het juiste antwoord staat apart in
-- question_keys, die gewone gebruikers niet kunnen lezen.
-- =====================================================================

create type public.app_role        as enum ('user', 'admin');
create type public.question_status as enum ('actief', 'onvolledig', 'inactief');
create type public.attempt_kind    as enum ('test', 'flashcards');
create type public.attempt_mode    as enum ('oefen', 'examen');
create type public.attempt_status  as enum ('bezig', 'ingediend');
create type public.report_status   as enum ('open', 'afgehandeld', 'afgewezen');

-- ---------------------------------------------------------------------
-- Gebruikersprofielen (1-op-1 met auth.users)
-- ---------------------------------------------------------------------
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text,
  display_name text check (char_length(display_name) <= 100),
  role         public.app_role not null default 'user',
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Vakken en onderdelen
-- ---------------------------------------------------------------------
create table public.subjects (
  id                        uuid primary key default gen_random_uuid(),
  code                      integer not null unique check (code between 1 and 999),
  name                      text not null check (char_length(name) between 1 and 120),
  pass_mark                 integer not null default 75 check (pass_mark between 1 and 100),
  exam_seconds_per_question integer not null default 75 check (exam_seconds_per_question between 10 and 600),
  sort_order                integer not null default 0,
  active                    boolean not null default true,
  created_at                timestamptz not null default now()
);

create table public.sections (
  id         uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.subjects (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 200),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (subject_id, name)
);

-- ---------------------------------------------------------------------
-- Vragen
-- ---------------------------------------------------------------------
create table public.questions (
  id               uuid primary key default gen_random_uuid(),
  subject_id       uuid not null references public.subjects (id) on delete restrict,
  section_id       uuid references public.sections (id) on delete set null,
  topic            text check (char_length(topic) <= 100),
  text             text not null check (char_length(text) between 1 and 5000),
  status           public.question_status not null default 'onvolledig',
  -- false = antwoord "beredeneerd, niet bevestigd door de school" (* in Word)
  answer_confirmed boolean not null default true,
  content_hash     text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  source_ref       text check (char_length(source_ref) <= 300),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (subject_id, content_hash)
);
create index questions_subject_idx on public.questions (subject_id, status);
create index questions_section_idx on public.questions (section_id);

create table public.question_options (
  id          uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  text        text not null check (char_length(text) between 1 and 2000),
  position    smallint not null check (position between 0 and 9),
  unique (question_id, position),
  unique (id, question_id)
);

-- Het juiste antwoord en de uitleg. Alleen admin mag deze tabel lezen;
-- gebruikers krijgen het antwoord enkel via servercode (database-functies)
-- en NOOIT tijdens een lopende examentest.
create table public.question_keys (
  question_id       uuid primary key references public.questions (id) on delete cascade,
  correct_option_id uuid,
  explanation       text check (char_length(explanation) <= 5000),
  updated_at        timestamptz not null default now(),
  -- het juiste antwoord moet een optie van DEZE vraag zijn
  foreign key (correct_option_id, question_id)
    references public.question_options (id, question_id) on delete restrict
);

create table public.question_images (
  id           uuid primary key default gen_random_uuid(),
  question_id  uuid not null references public.questions (id) on delete cascade,
  storage_path text not null unique
               check (storage_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,100}$'),
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now()
);
create index question_images_q_idx on public.question_images (question_id);

-- ---------------------------------------------------------------------
-- Pogingen (tests en flashcardsessies)
-- ---------------------------------------------------------------------
create table public.attempts (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (id) on delete cascade,
  kind           public.attempt_kind not null,
  mode           public.attempt_mode,
  subject_id     uuid references public.subjects (id) on delete set null,
  settings       jsonb not null default '{}'::jsonb,
  status         public.attempt_status not null default 'bezig',
  started_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  time_limit_s   integer check (time_limit_s > 0),
  time_used_s    integer not null default 0 check (time_used_s >= 0),
  current_index  integer not null default 0,
  submitted_at   timestamptz,
  correct        integer,
  total          integer,
  score_pct      numeric(5, 2),
  pass_mark      integer,
  passed         boolean,
  check ((kind = 'test' and mode is not null) or (kind = 'flashcards' and mode is null))
);
create index attempts_user_idx on public.attempts (user_id, started_at desc);

create table public.attempt_questions (
  attempt_id   uuid not null references public.attempts (id) on delete cascade,
  question_id  uuid not null references public.questions (id) on delete cascade,
  position     integer not null,
  option_order uuid[] not null,
  marked       boolean not null default false,
  done         boolean not null default false,
  primary key (attempt_id, question_id)
);
create index attempt_questions_q_idx on public.attempt_questions (question_id);

create table public.attempt_answers (
  attempt_id         uuid not null,
  question_id        uuid not null,
  selected_option_id uuid references public.question_options (id) on delete set null,
  is_correct         boolean,
  knew               boolean,
  answered_at        timestamptz not null default now(),
  primary key (attempt_id, question_id),
  foreign key (attempt_id, question_id)
    references public.attempt_questions (attempt_id, question_id) on delete cascade
);

-- ---------------------------------------------------------------------
-- Statistieken per gebruiker en vraag
-- ---------------------------------------------------------------------
create table public.question_stats (
  user_id        uuid not null references public.profiles (id) on delete cascade,
  question_id    uuid not null references public.questions (id) on delete cascade,
  times_correct  integer not null default 0,
  times_wrong    integer not null default 0,
  correct_streak integer not null default 0,
  fc_known       integer not null default 0,
  fc_unknown     integer not null default 0,
  last_seen      timestamptz,
  primary key (user_id, question_id)
);
create index question_stats_q_idx on public.question_stats (question_id);

create table public.progress_resets (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid not null references public.subjects (id) on delete cascade,
  reset_at   timestamptz not null default now()
);
create index progress_resets_idx on public.progress_resets (user_id, subject_id, reset_at desc);

-- ---------------------------------------------------------------------
-- Persoonlijke vlaggen, notities en foutmeldingen
-- ---------------------------------------------------------------------
create table public.flags (
  user_id     uuid not null references public.profiles (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, question_id)
);

create table public.notes (
  user_id     uuid not null references public.profiles (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 5000),
  updated_at  timestamptz not null default now(),
  primary key (user_id, question_id)
);

create table public.question_reports (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  question_id uuid not null references public.questions (id) on delete cascade,
  message     text not null check (char_length(message) between 3 and 2000),
  status      public.report_status not null default 'open',
  admin_reply text check (char_length(admin_reply) <= 2000),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null
);
create index question_reports_status_idx on public.question_reports (status, created_at desc);

-- ---------------------------------------------------------------------
-- Importlogboek (alleen admin)
-- ---------------------------------------------------------------------
create table public.import_batches (
  id           uuid primary key default gen_random_uuid(),
  subject_id   uuid not null references public.subjects (id) on delete cascade,
  file_name    text not null check (char_length(file_name) <= 255),
  created_by   uuid references public.profiles (id) on delete set null,
  status       text not null default 'voorbeeld' check (status in ('voorbeeld', 'bevestigd', 'geannuleerd')),
  report       jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  committed_at timestamptz
);

-- ---------------------------------------------------------------------
-- Integriteitstriggers
-- ---------------------------------------------------------------------
create or replace function public._touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger questions_touch before update on public.questions
  for each row execute function public._touch_updated_at();
create trigger question_keys_touch before update on public.question_keys
  for each row execute function public._touch_updated_at();
create trigger notes_touch before update on public.notes
  for each row execute function public._touch_updated_at();

-- Onderdeel moet bij hetzelfde vak horen als de vraag.
create or replace function public._check_question_section()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.section_id is not null and not exists (
    select 1 from public.sections s where s.id = new.section_id and s.subject_id = new.subject_id
  ) then
    raise exception 'Onderdeel hoort niet bij dit vak' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger questions_section_check before insert or update of section_id, subject_id
  on public.questions for each row execute function public._check_question_section();

-- Een ACTIEVE vraag moet 2 tot 5 opties en een juist antwoord hebben.
-- Uitgesteld tot het einde van de transactie, zodat vraag, opties en
-- antwoord samen kunnen worden aangemaakt.
create or replace function public._check_question_integrity()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_qid uuid;
  v_status public.question_status;
  v_n int;
  v_key uuid;
begin
  if tg_table_name = 'questions' then
    if tg_op = 'DELETE' then v_qid := old.id; else v_qid := new.id; end if;
  else
    if tg_op = 'DELETE' then v_qid := old.question_id; else v_qid := new.question_id; end if;
  end if;
  select q.status into v_status from public.questions q where q.id = v_qid;
  if v_status is null or v_status <> 'actief' then
    return null;
  end if;
  select count(*) into v_n from public.question_options o where o.question_id = v_qid;
  select k.correct_option_id into v_key from public.question_keys k where k.question_id = v_qid;
  if v_n < 2 or v_n > 5 then
    raise exception 'Een actieve vraag moet 2 tot 5 antwoordopties hebben' using errcode = '23514';
  end if;
  if v_key is null then
    raise exception 'Een actieve vraag moet een juist antwoord hebben' using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger questions_integrity
  after insert or update on public.questions
  deferrable initially deferred
  for each row execute function public._check_question_integrity();
create constraint trigger question_options_integrity
  after insert or update or delete on public.question_options
  deferrable initially deferred
  for each row execute function public._check_question_integrity();
create constraint trigger question_keys_integrity
  after insert or update or delete on public.question_keys
  deferrable initially deferred
  for each row execute function public._check_question_integrity();

-- Profiel automatisch aanmaken bij een nieuwe (uitgenodigde) gebruiker.
create or replace function public._handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    nullif(left(coalesce(new.raw_user_meta_data ->> 'display_name', ''), 100), '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public._handle_new_user();
