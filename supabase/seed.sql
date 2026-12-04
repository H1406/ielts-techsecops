-- Local development seed ONLY (supabase db reset). Never run in production.
-- Creates a demo teacher tenant with two classes. Sign in with Google or email OTP first,
-- then run:  select public.dev_claim_demo_tenant();  in the SQL editor while impersonating your user,
-- or attach yourself manually via the memberships table.

insert into public.tenants (id, name) values ('11111111-1111-1111-1111-111111111111', 'Lớp IELTS cô Linh')
on conflict do nothing;

insert into public.classes (id, tenant_id, name, band_min, band_max, term) values
  ('22222222-2222-2222-2222-222222222201', '11111111-1111-1111-1111-111111111111', 'IELTS 5.5 → 6.5 (T3-T5)', 5.5, 6.5, 'Khóa 12/2026'),
  ('22222222-2222-2222-2222-222222222202', '11111111-1111-1111-1111-111111111111', 'IELTS 6.0 → 7.0 (T7)', 6.0, 7.0, 'Khóa 12/2026')
on conflict do nothing;

insert into public.students (id, tenant_id, full_name, birth_year) values
  ('33333333-3333-3333-3333-333333333301', '11111111-1111-1111-1111-111111111111', 'Nguyễn Văn Minh', 2009),
  ('33333333-3333-3333-3333-333333333302', '11111111-1111-1111-1111-111111111111', 'Trần Thị Hoa', 1996),
  ('33333333-3333-3333-3333-333333333303', '11111111-1111-1111-1111-111111111111', 'Lê Quốc Bảo', 2008)
on conflict do nothing;

insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222201', '33333333-3333-3333-3333-333333333301', '2026-11-30'),
  ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222201', '33333333-3333-3333-3333-333333333303', '2026-11-30'),
  ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222202', '33333333-3333-3333-3333-333333333302', '2026-11-30');

-- Dev helper: make the calling user the owner of the demo tenant.
create or replace function public.dev_claim_demo_tenant() returns void
language sql security definer set search_path = public as $$
  insert into public.memberships (tenant_id, user_id, role_id)
  select '11111111-1111-1111-1111-111111111111', auth.uid(), id from public.roles where key = 'owner' and tenant_id is null
  on conflict do nothing;
$$;
