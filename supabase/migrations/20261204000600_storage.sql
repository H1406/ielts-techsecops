-- Private storage buckets for submission evidence and teaching material (FR-D02/D03, FR-E01, SEC-08).
-- Object path convention: submissions/<tenant_id>/<student_id>/<submission_id>/<file>
--                          materials/<tenant_id>/<material_id>/<file>

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('submissions', 'submissions', false, 10485760,
   array['audio/webm', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/mpeg', 'image/jpeg', 'image/png', 'image/webp']),
  ('materials', 'materials', false, 52428800,
   array['application/pdf', 'image/jpeg', 'image/png', 'audio/mpeg', 'audio/mp4', 'audio/m4a', 'audio/x-m4a'])
on conflict (id) do nothing;

create or replace function app.safe_uuid(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;
grant execute on function app.safe_uuid(text) to authenticated;

-- Students upload/read only inside their own folder.
create policy submissions_student_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'submissions'
              and app.safe_uuid((storage.foldername(name))[2]) in (select app.my_student_ids()));
create policy submissions_student_read on storage.objects for select to authenticated
  using (bucket_id = 'submissions'
         and app.safe_uuid((storage.foldername(name))[2]) in (select app.my_student_ids()));
-- Staff read work of students they can reach.
create policy submissions_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'submissions'
         and app.can_student(app.safe_uuid((storage.foldername(name))[2]), 'student.read'));

create policy materials_staff_rw on storage.objects for all to authenticated
  using (bucket_id = 'materials' and app.has_perm(app.safe_uuid((storage.foldername(name))[1]), 'challenge.write'))
  with check (bucket_id = 'materials' and app.has_perm(app.safe_uuid((storage.foldername(name))[1]), 'challenge.write'));
-- Students read material only through the materials table policy (released tasks of their classes).
create policy materials_student_read on storage.objects for select to authenticated
  using (bucket_id = 'materials'
         and exists (select 1 from public.materials m where m.id = app.safe_uuid((storage.foldername(name))[2])));
