-- =====================================================================
-- Fase 5: eigen notitie overnemen als extra uitleg
--  * een notitie is enkel zichtbaar voor de gebruiker zelf (bestond al)
--  * een beheerder kan zijn eigen notitie bij een vraag overnemen in de
--    extra uitleg; die wordt dan vergrendeld, zodat een import ze niet
--    overschrijft (tenzij de beheerder dat uitdrukkelijk kiest)
-- =====================================================================
create or replace function public.admin_note_to_extra(p_question uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := public._require_admin();
  v_body text;
begin
  select body into v_body from public.notes where user_id = v_uid and question_id = p_question;
  if v_body is null or btrim(v_body) = '' then
    raise exception 'Je hebt geen notitie bij deze vraag' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.questions where id = p_question) then
    raise exception 'Vraag niet gevonden' using errcode = 'P0002';
  end if;
  insert into public.question_keys (question_id, extra_explanation, extra_locked)
  values (p_question, left(btrim(v_body), 10000), true)
  on conflict (question_id) do update set extra_explanation = excluded.extra_explanation, extra_locked = true;
  return jsonb_build_object('extra_explanation', left(btrim(v_body), 10000), 'extra_locked', true);
end $$;

-- de beheerder kan het slot ook weer afzetten
create or replace function public.admin_set_extra_lock(p_question uuid, p_locked boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public._require_admin();
begin
  update public.question_keys set extra_locked = coalesce(p_locked, false) where question_id = p_question;
end $$;

revoke execute on function public.admin_note_to_extra(uuid), public.admin_set_extra_lock(uuid, boolean) from public, anon;
grant execute on function public.admin_note_to_extra(uuid), public.admin_set_extra_lock(uuid, boolean) to authenticated;
