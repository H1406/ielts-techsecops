-- Row Level Security for every table (tenant isolation, FR-A02, BR-06, SEC-08).
-- Staff access goes through app.has_perm / app.can_class / app.can_student.
-- Students see only rows tied to their own student record. Guardians have NO direct table access:
-- they read through the guardian-report Edge Function (service role, token-validated).

do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', r.tablename);
  end loop;
end $$;

create or replace function app.is_enrolled(p_class uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.enrollments e where e.class_id = p_class and e.student_id in (select app.my_student_ids()));
$$;

create or replace function app.challenge_class(p_challenge uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select class_id from public.challenges where id = p_challenge;
$$;

create or replace function app.submission_student(p_submission uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select student_id from public.submissions where id = p_submission;
$$;

-- Catalogue (read-only for signed-in users) -----------------------------------------------
create policy permissions_read on public.permissions for select to authenticated using (true);
create policy roles_read on public.roles for select to authenticated using (tenant_id is null or app.is_member(tenant_id));
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);

-- Tenancy ---------------------------------------------------------------------------------
create policy tenants_read on public.tenants for select to authenticated using (app.is_member(id));
create policy tenants_update on public.tenants for update to authenticated
  using (app.has_perm(id, 'tenant.manage')) with check (app.has_perm(id, 'tenant.manage'));

create policy profiles_own on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_own_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy memberships_read on public.memberships for select to authenticated
  using (user_id = auth.uid() or app.has_perm(tenant_id, 'tenant.manage'));
create policy memberships_write on public.memberships for all to authenticated
  using (app.has_perm(tenant_id, 'tenant.manage')) with check (app.has_perm(tenant_id, 'tenant.manage'));

create policy class_scopes_manage on public.membership_class_scopes for all to authenticated
  using (app.has_perm((select tenant_id from public.memberships where id = membership_id), 'tenant.manage'))
  with check (app.has_perm((select tenant_id from public.memberships where id = membership_id), 'tenant.manage'));

-- Classes & people --------------------------------------------------------------------------
create policy classes_read on public.classes for select to authenticated
  using (app.can_class(id, 'class.read') or app.is_enrolled(id));
create policy classes_insert on public.classes for insert to authenticated with check (app.has_perm(tenant_id, 'class.write'));
create policy classes_update on public.classes for update to authenticated
  using (app.can_class(id, 'class.write')) with check (app.has_perm(tenant_id, 'class.write'));
create policy classes_delete on public.classes for delete to authenticated using (app.can_class(id, 'class.delete'));

create policy students_read on public.students for select to authenticated
  using (app.can_student(id, 'student.read') or id in (select app.my_student_ids()));
create policy students_insert on public.students for insert to authenticated with check (app.has_perm(tenant_id, 'student.write'));
create policy students_update on public.students for update to authenticated
  using (app.can_student(id, 'student.write')) with check (app.has_perm(tenant_id, 'student.write'));
create policy students_delete on public.students for delete to authenticated using (app.has_perm(tenant_id, 'data.delete'));

create policy enrollments_read on public.enrollments for select to authenticated
  using (app.can_class(class_id, 'class.read') or student_id in (select app.my_student_ids()));
create policy enrollments_write on public.enrollments for all to authenticated
  using (app.can_class(class_id, 'class.write')) with check (app.can_class(class_id, 'class.write'));

-- Guardian contacts: owner only (TA cannot see parent contacts, SRS §3).
create policy guardians_read on public.guardians for select to authenticated using (app.has_perm(tenant_id, 'guardian.contact.read'));
create policy guardians_write on public.guardians for all to authenticated
  using (app.has_perm(tenant_id, 'guardian.write')) with check (app.has_perm(tenant_id, 'guardian.write'));
create policy guardian_links_read on public.guardian_links for select to authenticated using (app.has_perm(tenant_id, 'guardian.contact.read'));
create policy guardian_links_write on public.guardian_links for all to authenticated
  using (app.has_perm(tenant_id, 'guardian.write')) with check (app.has_perm(tenant_id, 'guardian.write'));
create policy guardian_tokens_manage on public.guardian_access_tokens for all to authenticated
  using (app.has_perm(tenant_id, 'guardian.write')) with check (app.has_perm(tenant_id, 'guardian.write'));

create policy invitations_manage on public.invitations for all to authenticated
  using (app.has_perm(tenant_id, 'student.write')) with check (app.has_perm(tenant_id, 'student.write'));

create policy teacher_notes_private on public.teacher_notes for all to authenticated
  using (app.has_perm(tenant_id, 'note.private')) with check (app.has_perm(tenant_id, 'note.private'));

create policy audit_read on public.audit_log for select to authenticated using (app.has_perm(tenant_id, 'audit.read'));

-- Challenges ---------------------------------------------------------------------------------
create policy templates_rw on public.challenge_templates for all to authenticated
  using (app.has_perm(tenant_id, 'challenge.write')) with check (app.has_perm(tenant_id, 'challenge.write'));

create policy challenges_read on public.challenges for select to authenticated
  using (app.can_class(class_id, 'class.read') or (status <> 'draft' and app.is_enrolled(class_id)));
create policy challenges_write on public.challenges for all to authenticated
  using (app.can_class(class_id, 'challenge.write')) with check (app.can_class(class_id, 'challenge.write'));

create policy vocab_read on public.challenge_vocab for select to authenticated
  using (exists (select 1 from public.challenges c where c.id = challenge_id)); -- inherits challenges_read
create policy vocab_write on public.challenge_vocab for all to authenticated
  using (app.can_class(app.challenge_class(challenge_id), 'challenge.write'))
  with check (app.can_class(app.challenge_class(challenge_id), 'challenge.write'));

-- SEC-08: material visible only to staff or students of a class that has a released task using it.
create policy materials_staff on public.materials for all to authenticated
  using (app.has_perm(tenant_id, 'challenge.write')) with check (app.has_perm(tenant_id, 'challenge.write'));
create policy materials_student on public.materials for select to authenticated
  using (exists (select 1 from public.tasks t where t.material_id = materials.id and t.released_at <= now()));

create policy tasks_staff_read on public.tasks for select to authenticated
  using (app.can_class(app.challenge_class(challenge_id), 'class.read'));
create policy tasks_student_read on public.tasks for select to authenticated
  using (released_at is not null and released_at <= now() and app.is_enrolled(app.challenge_class(challenge_id)));
create policy tasks_write on public.tasks for all to authenticated
  using (app.can_class(app.challenge_class(challenge_id), 'challenge.write'))
  with check (app.can_class(app.challenge_class(challenge_id), 'challenge.write'));

create policy task_edits_read on public.task_edits for select to authenticated using (app.has_perm(tenant_id, 'class.read'));

-- Work -----------------------------------------------------------------------------------------
create policy submissions_staff_read on public.submissions for select to authenticated using (app.can_student(student_id, 'student.read'));
create policy submissions_own on public.submissions for select to authenticated using (student_id in (select app.my_student_ids()));
-- Staff may excuse (BR-02: 'excused' is teacher-only). Students write only via RPCs.
create policy submissions_staff_update on public.submissions for update to authenticated
  using (app.can_student(student_id, 'submission.grade')) with check (app.can_student(student_id, 'submission.grade'));

create policy versions_staff on public.submission_versions for select to authenticated
  using (app.can_student(app.submission_student(submission_id), 'student.read'));
create policy versions_own on public.submission_versions for select to authenticated
  using (app.submission_student(submission_id) in (select app.my_student_ids()));

create policy grades_staff on public.grades for all to authenticated
  using (app.can_student(app.submission_student(submission_id), 'submission.grade'))
  with check (app.can_student(app.submission_student(submission_id), 'submission.grade'));
create policy grades_own on public.grades for select to authenticated
  using (app.submission_student(submission_id) in (select app.my_student_ids()));

create policy assessments_staff_read on public.assessments for select to authenticated using (app.can_student(student_id, 'student.read'));
create policy assessments_staff_write on public.assessments for all to authenticated
  using (app.can_student(student_id, 'assessment.write')) with check (app.can_student(student_id, 'assessment.write'));
create policy assessments_own on public.assessments for select to authenticated using (student_id in (select app.my_student_ids()));

-- Weekly loop ------------------------------------------------------------------------------------
create policy snapshots_staff on public.weekly_snapshots for select to authenticated using (app.can_class(class_id, 'class.read'));
create policy snapshots_own on public.weekly_snapshots for select to authenticated using (student_id in (select app.my_student_ids()));

create policy reports_staff_read on public.weekly_reports for select to authenticated using (app.has_perm(tenant_id, 'report.review'));
create policy reports_staff_update on public.weekly_reports for update to authenticated
  using (app.has_perm(tenant_id, 'report.review')) with check (app.has_perm(tenant_id, 'report.review'));
create policy reports_own on public.weekly_reports for select to authenticated
  using (status = 'sent' and student_id in (select app.my_student_ids()));

create policy deliveries_staff on public.report_deliveries for select to authenticated using (app.has_perm(tenant_id, 'report.review'));

create policy notifications_own on public.notifications for select to authenticated using (recipient_user = auth.uid());
create policy push_own on public.push_subscriptions for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy alerts_staff on public.teacher_alerts for select to authenticated
  using (app.has_perm(tenant_id, 'alert.read') and app.can_student(student_id, 'student.read'));

-- job_runs: no policies → only the service role (scheduler) can touch it.

-- Function privileges: internal helpers are not callable by clients directly; RPCs are.
revoke all on all functions in schema app from public, anon;
grant usage on schema app to authenticated;
grant execute on function app.has_perm(uuid, text), app.is_member(uuid), app.can_class(uuid, text),
  app.can_student(uuid, text), app.my_student_ids(), app.is_enrolled(uuid), app.challenge_class(uuid),
  app.submission_student(uuid) to authenticated;
revoke execute on function public.create_tenant(text), public.my_contexts(), public.save_draft(uuid, text),
  public.submit_work(uuid, text, text[], int), public.self_mark(uuid, text), public.set_late_reason(uuid, text) from public, anon;
grant execute on function public.create_tenant(text), public.my_contexts(), public.save_draft(uuid, text),
  public.submit_work(uuid, text, text[], int), public.self_mark(uuid, text), public.set_late_reason(uuid, text) to authenticated;
