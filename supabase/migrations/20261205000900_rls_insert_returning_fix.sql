-- =============================================================================================
-- Bug found while verifying the audit migrations on a real Supabase stack (pre-existing since
-- 20261204000500_rls.sql; reproduced on the original schema).
--
-- PROBLEM
--   INSERT ... RETURNING (supabase-js `.insert(...).select()`, used by "create class" and "add students")
--   failed with "new row violates row-level security policy". The SELECT policies of classes and students
--   called app.can_class(id) / app.can_student(id), which look the row up again by id; a STABLE function
--   runs on the statement's snapshot and cannot see the row being inserted, so the new row was never
--   visible to its own creator.
--
-- FIX
--   The SELECT policies also accept checks that use only the new row's own columns:
--     * tenant-wide staff (not class-scoped) holding the read permission for row.tenant_id;
--     * classes: the caller's own active membership is the class lead (set by classes_set_lead before
--       insert), so a class-scoped teacher sees the class they just created.
--   Existing branches are unchanged, so nobody gains access they did not already have.
-- =============================================================================================

create or replace function app.my_membership_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select m.id from public.memberships m join public.tenants t on t.id = m.tenant_id and t.status = 'active'
   where m.user_id = auth.uid() and m.status = 'active';
$$;
revoke all on function app.my_membership_ids() from public, anon;
grant execute on function app.my_membership_ids() to authenticated, service_role;

drop policy classes_read on public.classes;
create policy classes_read on public.classes for select to authenticated
  using (app.has_perm_unscoped(tenant_id, 'class.read')
         or (lead_membership_id in (select app.my_membership_ids()) and app.has_perm(tenant_id, 'class.read'))
         or app.can_class(id, 'class.read')
         or app.is_enrolled(id));

drop policy students_read on public.students;
create policy students_read on public.students for select to authenticated
  using (app.has_perm_unscoped(tenant_id, 'student.read')
         or app.can_student(id, 'student.read')
         or id in (select app.my_student_ids()));
