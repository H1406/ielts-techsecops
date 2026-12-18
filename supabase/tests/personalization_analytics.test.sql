-- Personalization impact analysis (pa_dataset): report.review on the class only, works without and with the
-- proposed personalization schema, returns statuses / scores / bands and never content.
\set QUIET on
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000000a1'), -- owner
  ('00000000-0000-0000-0000-0000000000a2'), -- TA scoped to P1 (no report.review)
  ('00000000-0000-0000-0000-0000000000a3'), -- student in P1
  ('00000000-0000-0000-0000-0000000000a4'); -- owner of another tenant
insert into public.tenants (id, name) values
  ('10000000-0000-0000-0000-0000000000a0', 'Tenant P'),
  ('10000000-0000-0000-0000-0000000000b0', 'Tenant Q');
insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, v.tenant::uuid, v.uid::uuid, r.id, v.scoped
from (values
  ('20000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a0', '00000000-0000-0000-0000-0000000000a1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000a0', '00000000-0000-0000-0000-0000000000a2', 'assistant', true),
  ('20000000-0000-0000-0000-0000000000a3', '10000000-0000-0000-0000-0000000000a0', '00000000-0000-0000-0000-0000000000a3', 'student', false),
  ('20000000-0000-0000-0000-0000000000a4', '10000000-0000-0000-0000-0000000000b0', '00000000-0000-0000-0000-0000000000a4', 'owner', false)
) v(id, tenant, uid, role_key, scoped) join public.roles r on r.key = v.role_key and r.tenant_id is null;
insert into public.classes (id, tenant_id, name) values ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a0', 'P1');
insert into public.membership_class_scopes values ('20000000-0000-0000-0000-0000000000a2', '30000000-0000-0000-0000-0000000000a1');
insert into public.students (id, tenant_id, user_id, full_name) values
  ('40000000-0000-0000-0000-0000000000a3', '10000000-0000-0000-0000-0000000000a0', '00000000-0000-0000-0000-0000000000a3', 'An');
insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-0000000000a0', '30000000-0000-0000-0000-0000000000a1', '40000000-0000-0000-0000-0000000000a3', current_date - 60);

-- Two past weeks: week 1 writing, week 2 a reading exercise in two levels.
create temp table pa_weeks as select app.week_start_of(current_date - 21) as w1, app.week_start_of(current_date - 14) as w2;
insert into public.challenges (id, tenant_id, class_id, week_start, theme, status)
select v.id::uuid, '10000000-0000-0000-0000-0000000000a0', '30000000-0000-0000-0000-0000000000a1', v.ws, v.theme, 'closed'
from pa_weeks, lateral (values ('60000000-0000-0000-0000-0000000000a1', w1, 'W1'), ('60000000-0000-0000-0000-0000000000a2', w2, 'W2')) v(id, ws, theme);
insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at)
select v.id::uuid, '10000000-0000-0000-0000-0000000000a0', v.ch::uuid, v.d, v.skill::public.skill, v.title, v.ev::public.evidence_type, 20,
       (v.d + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now() - interval '30 days'
from pa_weeks, lateral (values
  ('70000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000a1', w1, 'writing', 'Essay', 'text_or_photo'),
  ('70000000-0000-0000-0000-0000000000a2', '60000000-0000-0000-0000-0000000000a2', w2 + 3, 'reading', 'Reading (easier)', 'auto_graded'),
  ('70000000-0000-0000-0000-0000000000a3', '60000000-0000-0000-0000-0000000000a2', w2 + 3, 'reading', 'Reading (standard)', 'auto_graded')
) v(id, ch, d, skill, title, ev);
insert into public.submissions (id, tenant_id, task_id, student_id, status, evidence_at)
select v.id::uuid, '10000000-0000-0000-0000-0000000000a0', v.task::uuid, '40000000-0000-0000-0000-0000000000a3', v.st::public.submission_status, v.at
from pa_weeks, lateral (values
  ('80000000-0000-0000-0000-0000000000a1', '70000000-0000-0000-0000-0000000000a1', 'submitted', (w1 + time '10:00') at time zone 'Asia/Ho_Chi_Minh'),
  ('80000000-0000-0000-0000-0000000000a2', '70000000-0000-0000-0000-0000000000a2', 'submitted', (w2 + 3 + time '10:00') at time zone 'Asia/Ho_Chi_Minh')
) v(id, task, st, at);
insert into public.submission_versions (tenant_id, submission_id, body_text, word_count) values
  ('10000000-0000-0000-0000-0000000000a0', '80000000-0000-0000-0000-0000000000a1', 'SECRET ESSAY TEXT', 3);
insert into public.submission_versions (tenant_id, submission_id, answers, score, max_score, created_at) values
  ('10000000-0000-0000-0000-0000000000a0', '80000000-0000-0000-0000-0000000000a2', '{"q":"SECRET ANSWER"}', 3, 8, now() - interval '13 days'),
  ('10000000-0000-0000-0000-0000000000a0', '80000000-0000-0000-0000-0000000000a2', '{"q":"SECRET ANSWER"}', 6, 8, now() - interval '12 days');
insert into public.grades (tenant_id, submission_id, criteria, overall) values
  ('10000000-0000-0000-0000-0000000000a0', '80000000-0000-0000-0000-0000000000a1', '{"TA":6,"CC":6,"LR":6,"GRA":6}', 6);
insert into public.assessments (tenant_id, student_id, kind, taken_on, overall) values
  ('10000000-0000-0000-0000-0000000000a0', '40000000-0000-0000-0000-0000000000a3', 'baseline', current_date - 50, 5.5);

-- 1. Who may call it.
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); end $$;
set local role authenticated;
do $$ begin
  begin perform public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); raise exception 'TA read the analysis';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a3', true); end $$;
set local role authenticated;
do $$ begin
  begin perform public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); raise exception 'student read the analysis';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a4', true); end $$;
set local role authenticated;
do $$ begin
  begin perform public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); raise exception 'other tenant read the analysis';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
  begin perform public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); raise exception 'anon called pa_dataset';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 2. Owner, without the personalization schema: no variants, figures but no content.
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); end $$;
set local role authenticated;
do $$ declare v jsonb := public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); w jsonb; begin
  assert to_regclass('personalization.variant_assignments') is null, 'schema absent in this part';
  assert v ->> 'className' = 'P1', 'class name';
  assert jsonb_array_length(v -> 'students') = 1 and v -> 'students' -> 0 ->> 'name' = 'An', 'students';
  assert jsonb_array_length(v -> 'tasks') = 3, 'tasks';
  assert jsonb_array_length(v -> 'assignments') = 0, 'no assignments without the schema';
  select x into w from jsonb_array_elements(v -> 'work') x where x ->> 'taskId' = '70000000-0000-0000-0000-0000000000a2';
  assert (w ->> 'scorePct')::int = 75, 'latest attempt counts: ' || (w ->> 'scorePct');
  select x into w from jsonb_array_elements(v -> 'work') x where x ->> 'taskId' = '70000000-0000-0000-0000-0000000000a1';
  assert (w ->> 'band')::numeric = 6, 'band';
  assert v::text not like '%SECRET%', 'no submission content or answers';
  assert jsonb_array_length(v -> 'assessments') = 1, 'assessments';
end $$;
reset role;

-- 3. With the proposed personalization schema: variants, assignments and entrance tasks come through.
\ir ../mock/personalization/schema.sql
\set QUIET on
insert into personalization.variant_groups (id, tenant_id, class_id, week_start, skill, title)
select '90000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a0', '30000000-0000-0000-0000-0000000000a1', w2, 'reading', 'Reading' from pa_weeks;
insert into personalization.task_variants (tenant_id, task_id, group_id, level) values
  ('10000000-0000-0000-0000-0000000000a0', '70000000-0000-0000-0000-0000000000a2', '90000000-0000-0000-0000-0000000000a1', 'easier'),
  ('10000000-0000-0000-0000-0000000000a0', '70000000-0000-0000-0000-0000000000a3', '90000000-0000-0000-0000-0000000000a1', 'standard');
insert into personalization.variant_assignments (tenant_id, group_id, student_id, task_id, level, decided_by, assigned_at) values
  ('10000000-0000-0000-0000-0000000000a0', '90000000-0000-0000-0000-0000000000a1', '40000000-0000-0000-0000-0000000000a3',
   '70000000-0000-0000-0000-0000000000a2', 'easier', 'teacher', now() - interval '15 days');
insert into personalization.entrance_exam_tasks (tenant_id, task_id, part) values
  ('10000000-0000-0000-0000-0000000000a0', '70000000-0000-0000-0000-0000000000a1', 'writing');

set local role authenticated;
do $$ declare v jsonb := public.pa_dataset('30000000-0000-0000-0000-0000000000a1'); t jsonb; begin
  assert jsonb_array_length(v -> 'assignments') = 1 and v -> 'assignments' -> 0 ->> 'level' = 'easier', 'assignment';
  select x into t from jsonb_array_elements(v -> 'tasks') x where x ->> 'id' = '70000000-0000-0000-0000-0000000000a3';
  assert t ->> 'groupId' = '90000000-0000-0000-0000-0000000000a1' and t ->> 'level' = 'standard', 'variant on task';
  select x into t from jsonb_array_elements(v -> 'tasks') x where x ->> 'id' = '70000000-0000-0000-0000-0000000000a1';
  assert (t ->> 'diagnostic')::boolean, 'entrance task is diagnostic';
  assert t ->> 'groupId' is null, 'non-variant task';
end $$;
reset role;

\echo 'personalization_analytics: all assertions passed'
rollback;
