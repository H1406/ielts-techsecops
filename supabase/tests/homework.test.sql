-- Web homework (FR-HW01..HW06): staff create/update via RPC with class scope, keys hidden from students,
-- service-role attempt recording with BR-05 classification and the attempt cap.
\set QUIET on
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000000f1'), -- owner
  ('00000000-0000-0000-0000-0000000000f2'), -- TA scoped to F1
  ('00000000-0000-0000-0000-0000000000f3'), -- student in F1
  ('00000000-0000-0000-0000-0000000000f4'); -- student in F2
insert into public.tenants (id, name) values ('10000000-0000-0000-0000-00000000000f', 'Tenant F');
insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, '10000000-0000-0000-0000-00000000000f', v.uid::uuid, r.id, v.scoped
from (values
  ('20000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f2', 'assistant', true),
  ('20000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000f3', 'student', false),
  ('20000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000f4', 'student', false)
) v(id, uid, role_key, scoped) join public.roles r on r.key = v.role_key and r.tenant_id is null;
insert into public.classes (id, tenant_id, name) values
  ('30000000-0000-0000-0000-0000000000f1', '10000000-0000-0000-0000-00000000000f', 'F1'),
  ('30000000-0000-0000-0000-0000000000f2', '10000000-0000-0000-0000-00000000000f', 'F2');
insert into public.membership_class_scopes values ('20000000-0000-0000-0000-0000000000f2', '30000000-0000-0000-0000-0000000000f1');
insert into public.students (id, tenant_id, user_id, full_name) values
  ('40000000-0000-0000-0000-0000000000f3', '10000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000f3', 'An'),
  ('40000000-0000-0000-0000-0000000000f4', '10000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-0000000000f4', 'Bình');
insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-00000000000f', '30000000-0000-0000-0000-0000000000f1', '40000000-0000-0000-0000-0000000000f3', '2026-01-01'),
  ('10000000-0000-0000-0000-00000000000f', '30000000-0000-0000-0000-0000000000f2', '40000000-0000-0000-0000-0000000000f4', '2026-01-01');

create temp table hw_ids (k text primary key, id uuid);
grant all on hw_ids to authenticated;

-- A future Monday keeps the attempt on time whatever today's date is.
create temp table hw_payload as select jsonb_build_object(
  'classIds', jsonb_build_array('30000000-0000-0000-0000-0000000000f1'),
  'taskDate', app.week_start_of(current_date + 14), 'dueTime', '23:59', 'skill', 'reading', 'evidenceType', 'auto_graded',
  'title', 'Reading quiz', 'prompt', 'Read and answer', 'estMinutes', 20, 'maxAttempts', 2, 'answerReveal', 'after_submit',
  'releaseNow', true, 'theme', 'Bài tập',
  'questions', jsonb_build_array(
    jsonb_build_object('id', 'new-1', 'kind', 'single', 'prompt', 'Pick B', 'options', jsonb_build_array('A', 'B'), 'answer', 1, 'points', 1),
    jsonb_build_object('id', 'new-2', 'kind', 'tfng', 'prompt', 'Sky is green', 'answer', 'false', 'points', 1))) as p,
  app.week_start_of(current_date + 14) + 6 as sunday;
grant select on hw_payload to authenticated;

-- 1. TA outside scope is refused; owner creates; a released task gets its submissions.
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', true); end $$;
set local role authenticated;
do $$ begin
  begin
    perform public.hw_create_homework((select p from hw_payload) || jsonb_build_object('classIds', jsonb_build_array('30000000-0000-0000-0000-0000000000f2')));
    raise exception 'TA created homework outside scope';
  exception when insufficient_privilege then null; end;
  assert public.my_can_class('30000000-0000-0000-0000-0000000000f1', 'challenge.write'), 'TA in scope';
  assert not public.my_can_class('30000000-0000-0000-0000-0000000000f2', 'challenge.write'), 'TA out of scope';
end $$;
reset role;

do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true); end $$;
set local role authenticated;
do $$ declare v jsonb; begin
  v := public.hw_create_homework((select p from hw_payload));
  assert jsonb_array_length(v) = 1 and (v -> 0 ->> 'released')::boolean, format('created + released: %s', v);
  insert into hw_ids values ('task', (v -> 0 ->> 'taskId')::uuid);
  assert (select count(*) from public.task_questions where task_id = (select hw_ids.id from hw_ids where k = 'task')) = 2, 'owner sees 2 questions';
  -- Sunday is rejected (BR-01)
  begin
    perform public.hw_create_homework((select p from hw_payload) || jsonb_build_object('taskDate', (select sunday from hw_payload)));
    raise exception 'Sunday homework accepted';
  exception when check_violation then null; end;
end $$;
reset role;
insert into hw_ids select 'q1', id from public.task_questions where task_id = (select hw_ids.id from hw_ids where k = 'task') and position = 0;

-- 2. Students cannot read keys through PostgREST; write RPCs are not theirs.
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.task_questions) = 0, 'student must not see task_questions (answer keys)';
  assert (select count(*) from public.tasks where id = (select hw_ids.id from hw_ids where k = 'task')) = 1, 'student sees the released task';
  begin
    perform public.hw_record_attempt((select hw_ids.id from hw_ids where k = 'task'), '00000000-0000-0000-0000-0000000000f3', '{}', 2, 2);
    raise exception 'student called a service-role RPC';
  exception when insufficient_privilege then null; end;
  begin
    perform public.hw_update_homework((select hw_ids.id from hw_ids where k = 'task'), '{"title":"hacked"}');
    raise exception 'student updated homework';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 3. Service role: context only for the enrolled student; attempts classified and capped.
do $$ declare v jsonb; t uuid := (select hw_ids.id from hw_ids where k = 'task'); begin
  assert public.hw_student_context(t, '00000000-0000-0000-0000-0000000000f4') is null, 'other class: no context';
  v := public.hw_student_context(t, '00000000-0000-0000-0000-0000000000f3');
  assert jsonb_array_length(v -> 'questions') = 2 and v ->> 'status' = 'not_started', format('context: %s', v);
  perform public.hw_mark_started(t, '00000000-0000-0000-0000-0000000000f3');
  assert (public.hw_student_context(t, '00000000-0000-0000-0000-0000000000f3') ->> 'status') = 'in_progress', 'opened → in_progress';

  v := public.hw_record_attempt(t, '00000000-0000-0000-0000-0000000000f3', '{"x":1}', 1, 2);
  assert v ->> 'status' = 'submitted' and (v ->> 'attemptNo')::int = 1, format('first attempt: %s', v);
  v := public.hw_record_attempt(t, '00000000-0000-0000-0000-0000000000f3', '{"x":2}', 2, 2);
  assert v ->> 'status' = 'submitted' and (v ->> 'attemptNo')::int = 2, 'second attempt keeps status (FR-D05)';
  begin
    perform public.hw_record_attempt(t, '00000000-0000-0000-0000-0000000000f3', '{}', 0, 2);
    raise exception 'third attempt accepted';
  exception when raise_exception then
    assert sqlerrm = 'homework.attempts_exhausted', sqlerrm;
  end;
  assert jsonb_array_length(public.hw_student_context(t, '00000000-0000-0000-0000-0000000000f3') -> 'attempts') = 2, 'two attempts kept';
  begin
    perform public.hw_record_attempt(t, '00000000-0000-0000-0000-0000000000f4', '{}', 0, 2);
    raise exception 'non-enrolled student recorded an attempt';
  exception when insufficient_privilege then null; end;
end $$;

-- 4. Owner edits questions: kept id stays, foreign ids get new ids, change is logged (FR-C07).
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true); end $$;
set local role authenticated;
do $$ declare t uuid := (select hw_ids.id from hw_ids where k = 'task'); q1 uuid := (select hw_ids.id from hw_ids where k = 'q1'); begin
  perform public.hw_update_homework(t, jsonb_build_object('maxAttempts', 3, 'questions', jsonb_build_array(
    jsonb_build_object('id', q1, 'kind', 'single', 'prompt', 'Pick A', 'options', jsonb_build_array('A', 'B'), 'answer', 0, 'points', 1),
    jsonb_build_object('id', '70000000-0000-0000-0000-0000000000e1', 'kind', 'gap', 'prompt', 'The ___', 'answer', jsonb_build_array('cat'), 'points', 1))));
  assert (select count(*) from public.task_questions where task_id = t) = 2, 'two questions after edit';
  assert (select answer from public.task_questions where id = q1) = '0'::jsonb, 'kept question updated in place';
  assert not exists (select 1 from public.task_questions where id = '70000000-0000-0000-0000-0000000000e1'), 'foreign id not reused';
  begin
    perform public.hw_update_homework(t, '{"promptMedia":[{"type":"image","path":"10000000-0000-0000-0000-00000000000a/chart.jpg"}]}');
    raise exception 'image from another tenant accepted';
  exception when insufficient_privilege then null; end;
  perform public.hw_update_homework(t, '{"promptMedia":[{"type":"image","path":"10000000-0000-0000-0000-00000000000f/chart.jpg"}]}');
  assert (select max_attempts from public.tasks where id = t) = 3, 'settings updated';
  assert exists (select 1 from public.task_edits where task_id = t and after ? 'questions'), 'question edit logged';
end $$;
reset role;

-- 5. Prompt images (SEC-08): readable by students who can see the task, not by other classes.
insert into storage.objects (bucket_id, name) values
  ('task-media', '10000000-0000-0000-0000-00000000000f/chart.jpg'),
  ('task-media', '10000000-0000-0000-0000-00000000000f/unattached.jpg');
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f3', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from storage.objects where bucket_id = 'task-media') = 1, 'student sees only the attached image';
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f4', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from storage.objects where bucket_id = 'task-media') = 0, 'other class sees no image';
end $$;
reset role;

\echo 'homework: all assertions passed'
rollback;
