-- =====================================================================
-- PPL-oefentool: rechten en Row Level Security
--
-- Principes
--  * RLS staat aan op ELKE tabel in public (de test controleert dat).
--  * De rol anon (niet ingelogd) krijgt GEEN enkel tabelrecht: ook als
--    een policy ooit fout zou zijn, kan een bezoeker niets lezen.
--  * Pogingen, antwoorden en statistieken zijn voor de gebruiker alleen
--    leesbaar; schrijven gebeurt uitsluitend via database-functies
--    (security definer) die zelf controleren wat mag. Scores komen dus
--    nooit uit de browser.
--  * question_keys (juiste antwoorden) is alleen leesbaar voor admin.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Hulpfuncties voor policies
-- ---------------------------------------------------------------------
create or replace function public.is_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.active
  );
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.role = 'admin'
  );
$$;

-- ---------------------------------------------------------------------
-- Tabelrechten: eerst alles intrekken, dan minimaal toekennen
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- Inhoud: lezen voor ingelogden, schrijven (door RLS) enkel admin
grant select on public.subjects, public.sections, public.questions,
                public.question_options, public.question_images to authenticated;
grant insert, update, delete on public.subjects, public.sections, public.questions,
                public.question_options, public.question_images to authenticated;
grant select, insert, update, delete on public.question_keys to authenticated; -- RLS: enkel admin
grant select, insert, update, delete on public.import_batches to authenticated; -- RLS: enkel admin

-- Profielen: lezen (eigen rij; admin alles), wijzigen enkel admin
grant select, update on public.profiles to authenticated;

-- Eigen gegevens: enkel lezen (schrijven via functies)
grant select on public.attempts, public.attempt_questions, public.attempt_answers,
                public.question_stats, public.progress_resets to authenticated;

-- Vlaggen, notities: volledig eigen beheer
grant select, insert, update, delete on public.flags, public.notes to authenticated;

-- Foutmeldingen: aanmaken door gebruiker, afhandelen door admin
grant select, insert, update, delete on public.question_reports to authenticated;

-- ---------------------------------------------------------------------
-- RLS aanzetten op ALLE tabellen
-- ---------------------------------------------------------------------
alter table public.profiles          enable row level security;
alter table public.subjects          enable row level security;
alter table public.sections          enable row level security;
alter table public.questions         enable row level security;
alter table public.question_options  enable row level security;
alter table public.question_keys     enable row level security;
alter table public.question_images   enable row level security;
alter table public.attempts          enable row level security;
alter table public.attempt_questions enable row level security;
alter table public.attempt_answers   enable row level security;
alter table public.question_stats    enable row level security;
alter table public.progress_resets   enable row level security;
alter table public.flags             enable row level security;
alter table public.notes             enable row level security;
alter table public.question_reports  enable row level security;
alter table public.import_batches    enable row level security;

-- Ook voor de eigenaar afdwingen (bescherming tegen vergissingen)
alter table public.question_keys force row level security;

-- ---------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- subjects / sections
-- ---------------------------------------------------------------------
create policy subjects_select on public.subjects for select to authenticated
  using (public.is_active() and (active or public.is_admin()));
create policy subjects_admin_insert on public.subjects for insert to authenticated
  with check (public.is_admin());
create policy subjects_admin_update on public.subjects for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy subjects_admin_delete on public.subjects for delete to authenticated
  using (public.is_admin());

create policy sections_select on public.sections for select to authenticated
  using (public.is_active());
create policy sections_admin_insert on public.sections for insert to authenticated
  with check (public.is_admin());
create policy sections_admin_update on public.sections for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy sections_admin_delete on public.sections for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- questions / options / images (gebruikers zien enkel actieve vragen)
-- ---------------------------------------------------------------------
create policy questions_select on public.questions for select to authenticated
  using (public.is_active() and (status = 'actief' or public.is_admin()));
create policy questions_admin_insert on public.questions for insert to authenticated
  with check (public.is_admin());
create policy questions_admin_update on public.questions for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy questions_admin_delete on public.questions for delete to authenticated
  using (public.is_admin());

create policy options_select on public.question_options for select to authenticated
  using (public.is_active() and exists (
    select 1 from public.questions q
    where q.id = question_id and (q.status = 'actief' or public.is_admin())
  ));
create policy options_admin_insert on public.question_options for insert to authenticated
  with check (public.is_admin());
create policy options_admin_update on public.question_options for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy options_admin_delete on public.question_options for delete to authenticated
  using (public.is_admin());

create policy images_select on public.question_images for select to authenticated
  using (public.is_active() and exists (
    select 1 from public.questions q
    where q.id = question_id and (q.status = 'actief' or public.is_admin())
  ));
create policy images_admin_insert on public.question_images for insert to authenticated
  with check (public.is_admin());
create policy images_admin_update on public.question_images for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy images_admin_delete on public.question_images for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- question_keys: ENKEL admin
-- ---------------------------------------------------------------------
create policy keys_admin_select on public.question_keys for select to authenticated
  using (public.is_admin());
create policy keys_admin_insert on public.question_keys for insert to authenticated
  with check (public.is_admin());
create policy keys_admin_update on public.question_keys for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy keys_admin_delete on public.question_keys for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- Eigen pogingen en statistieken: enkel lezen
-- ---------------------------------------------------------------------
create policy attempts_own_select on public.attempts for select to authenticated
  using (user_id = auth.uid() and public.is_active());

create policy attempt_questions_own_select on public.attempt_questions for select to authenticated
  using (public.is_active() and exists (
    select 1 from public.attempts a where a.id = attempt_id and a.user_id = auth.uid()
  ));

create policy attempt_answers_own_select on public.attempt_answers for select to authenticated
  using (public.is_active() and exists (
    select 1 from public.attempts a where a.id = attempt_id and a.user_id = auth.uid()
  ));

create policy stats_own_select on public.question_stats for select to authenticated
  using (user_id = auth.uid() and public.is_active());

create policy resets_own_select on public.progress_resets for select to authenticated
  using (user_id = auth.uid() and public.is_active());

-- ---------------------------------------------------------------------
-- Vlaggen en notities: volledig eigen beheer
-- ---------------------------------------------------------------------
create policy flags_own_select on public.flags for select to authenticated
  using (user_id = auth.uid() and public.is_active());
create policy flags_own_insert on public.flags for insert to authenticated
  with check (user_id = auth.uid() and public.is_active());
create policy flags_own_delete on public.flags for delete to authenticated
  using (user_id = auth.uid() and public.is_active());

create policy notes_own_select on public.notes for select to authenticated
  using (user_id = auth.uid() and public.is_active());
create policy notes_own_insert on public.notes for insert to authenticated
  with check (user_id = auth.uid() and public.is_active());
create policy notes_own_update on public.notes for update to authenticated
  using (user_id = auth.uid() and public.is_active())
  with check (user_id = auth.uid() and public.is_active());
create policy notes_own_delete on public.notes for delete to authenticated
  using (user_id = auth.uid() and public.is_active());

-- ---------------------------------------------------------------------
-- Foutmeldingen
-- ---------------------------------------------------------------------
create policy reports_select on public.question_reports for select to authenticated
  using ((user_id = auth.uid() and public.is_active()) or public.is_admin());
create policy reports_own_insert on public.question_reports for insert to authenticated
  with check (
    user_id = auth.uid() and public.is_active()
    and status = 'open' and admin_reply is null
    and resolved_at is null and resolved_by is null
  );
create policy reports_admin_update on public.question_reports for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy reports_admin_delete on public.question_reports for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- Importlogboek
-- ---------------------------------------------------------------------
create policy import_admin_all_select on public.import_batches for select to authenticated
  using (public.is_admin());
create policy import_admin_insert on public.import_batches for insert to authenticated
  with check (public.is_admin());
create policy import_admin_update on public.import_batches for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy import_admin_delete on public.import_batches for delete to authenticated
  using (public.is_admin());

-- Handige standaardwaarden: de eigen gebruiker (de policies controleren
-- dat er nooit een andere user_id wordt ingevuld).
alter table public.flags            alter column user_id set default auth.uid();
alter table public.notes            alter column user_id set default auth.uid();
alter table public.question_reports alter column user_id set default auth.uid();
