-- FR-C07: editing a released task notifies enrolled students once per task per day; unreleased edits are silent.
\set QUIET on
begin;
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000d1');
insert into public.tenants (id, name) values ('10000000-0000-0000-0000-00000000000d', 'Tenant D');
insert into public.classes (id, tenant_id, name) values ('30000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-00000000000d', 'D1');
insert into public.students (id, tenant_id, user_id, full_name) values
  ('40000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000d1', 'An'),
  ('40000000-0000-0000-0000-0000000000d2', '10000000-0000-0000-0000-00000000000d', null, 'Bình'),
  ('40000000-0000-0000-0000-0000000000d3', '10000000-0000-0000-0000-00000000000d', null, 'Left');
insert into public.enrollments (tenant_id, class_id, student_id, joined_on, left_on, status) values
  ('10000000-0000-0000-0000-00000000000d', '30000000-0000-0000-0000-0000000000d1', '40000000-0000-0000-0000-0000000000d1', '2026-01-01', null, 'active'),
  ('10000000-0000-0000-0000-00000000000d', '30000000-0000-0000-0000-0000000000d1', '40000000-0000-0000-0000-0000000000d2', '2026-01-01', null, 'active'),
  ('10000000-0000-0000-0000-00000000000d', '30000000-0000-0000-0000-0000000000d1', '40000000-0000-0000-0000-0000000000d3', '2026-01-01', '2026-11-01', 'left');
insert into public.challenges (id, tenant_id, class_id, week_start, theme, status) values
  ('60000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-00000000000d', '30000000-0000-0000-0000-0000000000d1', '2026-12-07', 'T', 'running');
insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at) values
  ('70000000-0000-0000-0000-0000000000d1', '10000000-0000-0000-0000-00000000000d', '60000000-0000-0000-0000-0000000000d1', '2026-12-07', 'writing', 'Essay', 'text_or_photo', 30, '2026-12-07 16:59:00+00', now()),
  ('70000000-0000-0000-0000-0000000000d2', '10000000-0000-0000-0000-00000000000d', '60000000-0000-0000-0000-0000000000d1', '2026-12-08', 'writing', 'Later', 'text_or_photo', 30, '2026-12-08 16:59:00+00', null);

do $$ declare v_n int; v_p jsonb; begin
  update public.tasks set prompt = 'fixed typo' where id = '70000000-0000-0000-0000-0000000000d1';
  update public.tasks set title = 'Essay (v2)' where id = '70000000-0000-0000-0000-0000000000d1';
  update public.tasks set prompt = 'draft change' where id = '70000000-0000-0000-0000-0000000000d2';
  select count(*) into v_n from public.notifications where kind = 'task_edited';
  assert v_n = 2, format('one notice per enrolled student (left student and unreleased task excluded), got %s', v_n);
  select payload into v_p from public.notifications where kind = 'task_edited' and student_id = '40000000-0000-0000-0000-0000000000d1';
  assert v_p ->> 'title' = 'Essay (v2)', 'second edit the same day refreshes the pending notice';
  assert v_p ->> 'task_id' = '70000000-0000-0000-0000-0000000000d1';
  assert (select count(*) from public.task_edits) = 2, 'unreleased task edits are not logged';
end $$;
\echo 'task_edit_notices: all assertions passed'
rollback;
