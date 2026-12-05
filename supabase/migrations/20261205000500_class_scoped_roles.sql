-- =============================================================================================
-- Audit item 6: "a teacher sees only their own classes", enforced by the database (R3-ready).
--
-- PROBLEM
--   * class_scoped was a free boolean on each membership. Creating an assistant membership without it
--     (or flipping it to false) silently gave that assistant every class of the tenant (fail-open).
--   * There was no class-limited teacher role for a centre (R3): a second teacher could only be an
--     'owner' (sees everything) or an 'assistant' (cannot manage students, guardians or reports).
--   * classes.lead_membership_id existed but no rule used it.
--   * Several policies were tenant-wide even for class-scoped staff: guardians, guardian links,
--     private notes, weekly reports, deliveries, task edit log, invitations, alerts.
--   * Submissions, versions and grades were scoped by STUDENT, not by the task's class: an assistant of
--     class A could read and grade the same student's work in class B.
--
-- WHAT THIS MIGRATION DOES
--   1. roles.class_scoped: scoping is a property of the role. memberships.class_scoped is now always copied
--      from the role by a trigger (existing rows are back-filled). assistant = scoped.
--   2. New system role 'teacher' (class-scoped; for centres, R3): manages students, guardians, homework,
--      grading and reports of ITS classes only. No tenant settings, deletion, export or audit access.
--      Mirrored in domain/permissions.ts (permissions.test.ts checks every cell).
--   3. A class created by a class-scoped member is put in their scope and they become its lead; setting
--      lead_membership_id adds the scope. When a member stops being active, they stop leading classes.
--   4. Policies above rewritten to be class-aware (app.can_class / app.can_student), with the tenant-wide
--      branch kept only for members that are NOT class-scoped (owner).
--   5. Work rows (submissions, versions, grades) are scoped by the class of their task.
--
-- Known R3 follow-ups (API layer, not database): routes that check a tenant-wide permission through
-- my_has_perm (e.g. send report, delete student) must also check the class for scoped roles.
-- =============================================================================================

-- 1. Scoping belongs to the role ------------------------------------------------------------------
alter table public.roles add column class_scoped boolean not null default false;
update public.roles set class_scoped = true where tenant_id is null and key = 'assistant';

create or replace function app.memberships_scope_from_role() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select r.class_scoped into new.class_scoped from public.roles r where r.id = new.role_id;
  return new;
end $$;
create trigger memberships_scope_from_role before insert or update of role_id, class_scoped on public.memberships
  for each row execute function app.memberships_scope_from_role();

update public.memberships m set class_scoped = r.class_scoped from public.roles r
 where r.id = m.role_id and m.class_scoped is distinct from r.class_scoped;

-- 2. Class-scoped teacher role (R3). Same seed shape as core_tenancy so permissions.test.ts can parse it.
insert into public.roles (key, name, class_scoped) values ('teacher', 'Giáo viên (theo lớp)', true);

insert into public.role_permissions (role_id, permission_key)
select r.id, p.perm from public.roles r
join (values
  ('teacher', 'class.read'), ('teacher', 'class.write'), ('teacher', 'student.read'), ('teacher', 'student.write'),
  ('teacher', 'guardian.contact.read'), ('teacher', 'guardian.write'), ('teacher', 'challenge.write'),
  ('teacher', 'submission.grade'), ('teacher', 'assessment.write'), ('teacher', 'report.review'),
  ('teacher', 'report.send'), ('teacher', 'note.private'), ('teacher', 'alert.read')
) as p(role_key, perm) on p.role_key = r.key and r.tenant_id is null;

-- 3. Lead teacher and automatic scope ------------------------------------------------------------------
create or replace function app.classes_set_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.lead_membership_id is null then
    select m.id into new.lead_membership_id
      from public.memberships m
     where m.user_id = auth.uid() and m.tenant_id = new.tenant_id and m.status = 'active' and m.class_scoped
     order by m.created_at limit 1;
  end if;
  return new;
end $$;
create trigger classes_set_lead before insert on public.classes
  for each row execute function app.classes_set_lead();

create or replace function app.classes_scope_lead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.lead_membership_id is not null then
    if not exists (select 1 from public.memberships m where m.id = new.lead_membership_id and m.tenant_id = new.tenant_id) then
      perform app.raise_error('permission.denied', jsonb_build_object('lead_membership_id', new.lead_membership_id, 'reason', 'other_tenant'));
    end if;
    insert into public.membership_class_scopes (membership_id, class_id)
    select new.lead_membership_id, new.id
     where exists (select 1 from public.memberships m where m.id = new.lead_membership_id and m.class_scoped)
    on conflict do nothing;
  end if;
  return null;
end $$;
create trigger classes_scope_lead after insert or update of lead_membership_id on public.classes
  for each row execute function app.classes_scope_lead();

create or replace function app.memberships_inactive_unlead() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status <> 'active' and old.status = 'active' then
    update public.classes set lead_membership_id = null where lead_membership_id = new.id;
  end if;
  return null;
end $$;
create trigger memberships_inactive_unlead after update of status on public.memberships
  for each row execute function app.memberships_inactive_unlead();

-- 4/5. Class-aware helpers and policies ----------------------------------------------------------------
-- Holds the permission through a membership that is NOT class-scoped (tenant-wide staff, e.g. owner).
create or replace function app.has_perm_unscoped(p_tenant uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.memberships m
      join public.tenants t on t.id = m.tenant_id and t.status = 'active'
      join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
     where m.user_id = auth.uid() and m.tenant_id = p_tenant and m.status = 'active' and not m.class_scoped
  );
$$;

create or replace function app.submission_class(p_submission uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select c.class_id from public.submissions s join public.tasks t on t.id = s.task_id join public.challenges c on c.id = t.challenge_id
   where s.id = p_submission;
$$;

create or replace function app.report_student(p_report uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select student_id from public.weekly_reports where id = p_report;
$$;

create or replace function app.guardian_link_student(p_link uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select student_id from public.guardian_links where id = p_link;
$$;

-- Guardian contacts: tenant-wide staff, or scoped staff for guardians of students in their classes.
create or replace function app.can_guardian(p_guardian uuid, p_tenant uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_perm_unscoped(p_tenant, p_perm)
      or exists (select 1 from public.guardian_links gl where gl.guardian_id = p_guardian and app.can_student(gl.student_id, p_perm));
$$;

revoke all on function app.has_perm_unscoped(uuid, text), app.submission_class(uuid), app.report_student(uuid),
  app.guardian_link_student(uuid), app.can_guardian(uuid, uuid, text) from public, anon;
grant execute on function app.has_perm_unscoped(uuid, text), app.submission_class(uuid), app.report_student(uuid),
  app.guardian_link_student(uuid), app.can_guardian(uuid, uuid, text) to authenticated, service_role;
grant execute on function app.task_class(uuid) to authenticated;

drop policy guardians_read on public.guardians;
drop policy guardians_write on public.guardians;
create policy guardians_read on public.guardians for select to authenticated
  using (app.can_guardian(id, tenant_id, 'guardian.contact.read'));
-- A new guardian row is created before its link; creating needs the tenant permission, editing needs scope.
create policy guardians_insert on public.guardians for insert to authenticated
  with check (app.has_perm(tenant_id, 'guardian.write'));
create policy guardians_update on public.guardians for update to authenticated
  using (app.can_guardian(id, tenant_id, 'guardian.write')) with check (app.has_perm(tenant_id, 'guardian.write'));
create policy guardians_delete on public.guardians for delete to authenticated
  using (app.can_guardian(id, tenant_id, 'guardian.write'));

drop policy guardian_links_read on public.guardian_links;
drop policy guardian_links_write on public.guardian_links;
create policy guardian_links_read on public.guardian_links for select to authenticated
  using (app.can_student(student_id, 'guardian.contact.read'));
create policy guardian_links_write on public.guardian_links for all to authenticated
  using (app.can_student(student_id, 'guardian.write')) with check (app.can_student(student_id, 'guardian.write'));

drop policy guardian_tokens_manage on public.guardian_access_tokens;
create policy guardian_tokens_manage on public.guardian_access_tokens for all to authenticated
  using (app.can_student(app.guardian_link_student(guardian_link_id), 'guardian.write'))
  with check (app.can_student(app.guardian_link_student(guardian_link_id), 'guardian.write'));

drop policy invitations_manage on public.invitations;
create policy invitations_manage on public.invitations for all to authenticated
  using (case kind when 'student'  then app.can_student(student_id, 'student.write')
                   when 'guardian' then app.can_student(app.guardian_link_student(guardian_link_id), 'guardian.write')
                   else app.has_perm(tenant_id, 'tenant.manage') end)
  with check (case kind when 'student'  then app.can_student(student_id, 'student.write')
                        when 'guardian' then app.can_student(app.guardian_link_student(guardian_link_id), 'guardian.write')
                        else app.has_perm(tenant_id, 'tenant.manage') end);

drop policy teacher_notes_private on public.teacher_notes;
create policy teacher_notes_private on public.teacher_notes for all to authenticated
  using (app.can_student(student_id, 'note.private')) with check (app.can_student(student_id, 'note.private'));

drop policy task_edits_read on public.task_edits;
create policy task_edits_read on public.task_edits for select to authenticated
  using (app.can_class(app.task_class(task_id), 'class.read'));

drop policy submissions_staff_read on public.submissions;
drop policy submissions_staff_update on public.submissions;
create policy submissions_staff_read on public.submissions for select to authenticated
  using (app.can_class(app.task_class(task_id), 'student.read'));
create policy submissions_staff_update on public.submissions for update to authenticated
  using (app.can_class(app.task_class(task_id), 'submission.grade'))
  with check (app.can_class(app.task_class(task_id), 'submission.grade'));

drop policy versions_staff on public.submission_versions;
create policy versions_staff on public.submission_versions for select to authenticated
  using (app.can_class(app.submission_class(submission_id), 'student.read'));

drop policy grades_staff on public.grades;
create policy grades_staff on public.grades for all to authenticated
  using (app.can_class(app.submission_class(submission_id), 'submission.grade'))
  with check (app.can_class(app.submission_class(submission_id), 'submission.grade'));

drop policy reports_staff_read on public.weekly_reports;
drop policy reports_staff_update on public.weekly_reports;
create policy reports_staff_read on public.weekly_reports for select to authenticated
  using (app.can_student(student_id, 'report.review'));
create policy reports_staff_update on public.weekly_reports for update to authenticated
  using (app.can_student(student_id, 'report.review')) with check (app.can_student(student_id, 'report.review'));

drop policy deliveries_staff on public.report_deliveries;
create policy deliveries_staff on public.report_deliveries for select to authenticated
  using (app.can_student(app.report_student(report_id), 'report.review'));

drop policy alerts_staff on public.teacher_alerts;
create policy alerts_staff on public.teacher_alerts for select to authenticated
  using (app.can_class(class_id, 'alert.read'));
