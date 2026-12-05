-- =====================================================================
-- PPL-oefentool: opslag (Supabase Storage)
--  * question-images : PRIVÉ, afbeeldingen bij vragen. Lezen enkel voor
--                      actieve ingelogde gebruikers via tijdelijk
--                      ondertekende links; schrijven enkel admin.
--  * imports         : PRIVÉ, geüploade Word-bestanden en tijdelijke
--                      afbeeldingen van een import. Enkel admin.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('question-images', 'question-images', false, 10485760,
   array['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  ('imports', 'imports', false, 26214400,
   array['application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Lezen van vraagafbeeldingen: actieve gebruikers
create policy "question-images lezen" on storage.objects for select to authenticated
  using (bucket_id = 'question-images' and public.is_active());

-- Schrijven van vraagafbeeldingen: enkel admin
create policy "question-images admin insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'question-images' and public.is_admin());
create policy "question-images admin update" on storage.objects for update to authenticated
  using (bucket_id = 'question-images' and public.is_admin())
  with check (bucket_id = 'question-images' and public.is_admin());
create policy "question-images admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'question-images' and public.is_admin());

-- Importmap: enkel admin
create policy "imports admin select" on storage.objects for select to authenticated
  using (bucket_id = 'imports' and public.is_admin());
create policy "imports admin insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'imports' and public.is_admin());
create policy "imports admin update" on storage.objects for update to authenticated
  using (bucket_id = 'imports' and public.is_admin())
  with check (bucket_id = 'imports' and public.is_admin());
create policy "imports admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'imports' and public.is_admin());
