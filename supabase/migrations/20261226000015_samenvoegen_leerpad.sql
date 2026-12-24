-- =====================================================================
-- Dubbels samenvoegen: ook de vooruitgang in het leerpad gaat mee naar de
-- vraag die blijft (resultaten zijn heilig).
-- =====================================================================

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

    -- leerpad: niveaus samenvoegen, antwoorden meeverhuizen, lopende lessen bijwerken
    insert into public.learn_items as li (user_id, question_id, level, due_on, seen, correct, wrong, last_seen, seeded)
    select user_id, p_keep, level, due_on, seen, correct, wrong, last_seen, seeded
      from public.learn_items where question_id = v_rid
    on conflict (user_id, question_id) do update
       set level = greatest(li.level, excluded.level), due_on = least(li.due_on, excluded.due_on),
           seen = li.seen + excluded.seen, correct = li.correct + excluded.correct, wrong = li.wrong + excluded.wrong,
           last_seen = greatest(li.last_seen, excluded.last_seen), seeded = li.seeded and excluded.seeded;
    delete from public.learn_items where question_id = v_rid;
    update public.learn_answers
       set question_id = p_keep, option_id = (v_map ->> option_id::text)::uuid
     where question_id = v_rid;
    update public.learn_lessons
       set questions = array_remove(questions, v_rid), queue = array_remove(queue, v_rid)
     where status = 'bezig' and v_rid = any (questions);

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
