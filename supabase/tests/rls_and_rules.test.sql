-- RLS isolation and business-rule constraints. Run by scripts/test-db.sh (plain Postgres + stubs).
-- Each check raises on failure, so psql ON_ERROR_STOP fails the run.
\set QUIET on
begin;

-- ---------------------------------------------------------------------------
-- Fixtures (as superuser, RLS bypassed)
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner-a@test'),
  ('00000000-0000-0000-0000-0000000000a2', 'ta-a@test'),
  ('00000000-0000-0000-0000-0000000000b1', 'owner-b@test'),
  ('00000000-0000-0000-0000-0000000000c1', 'student1@test'),
  ('00000000-0000-0000-0000-0000000000c2', 'student2@test');

insert into public.tenants (id, name) values
  ('10000000-0000-0000-0000-00000000000a', 'Tenant A'),
  ('10000000-0000-0000-0000-00000000000b', 'Tenant B');

insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, v.tenant::uuid, v.uid::uuid, r.id, v.scoped
from (values
  ('20000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'assistant', true),
  ('20000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'student', false),
  ('20000000-0000-0000-0000-0000000000c2', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c2', 'student', false)
) v(id, tenant, uid, role_key, scoped)
join public.roles r on r.key = v.role_key and r.tenant_id is null;

insert into public.classes (id, tenant_id, name) values
  ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-00000000000a', 'A1'),
  ('30000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-00000000000a', 'A2'),
  ('30000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', 'B1');

insert into public.membership_class_scopes values
  ('20000000-0000-0000-0000-0000000000a2', '30000000-0000-0000-0000-0000000000a1');

insert into public.students (id, tenant_id, user_id, full_name, birth_year) values
  ('40000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'Minh', 2009),
  ('40000000-0000-0000-0000-0000000000c2', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c2', 'Hoa', 1996),
  ('40000000-0000-0000-0000-0000000000b9', '10000000-0000-0000-0000-00000000000b', null, 'B student', 2008);

insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-0000000000a1', '40000000-0000-0000-0000-0000000000c1', '2026-01-01'),
  ('10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-0000000000a2', '40000000-0000-0000-0000-0000000000c2', '2026-01-01'),
  ('10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-0000000000b1', '40000000-0000-0000-0000-0000000000b9', '2026-01-01');

insert into public.guardians (id, tenant_id, full_name, email) values
  ('50000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', 'Bác Thành', 'parent@test.local');
insert into public.guardian_links (tenant_id, student_id, guardian_id, consent_at, consent_record) values
  ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', '50000000-0000-0000-0000-0000000000c1', now(),
   jsonb_build_object('via', 'test', 'at', now()));

-- Challenge in a future week (released now) so submissions are on time regardless of today's date.
insert into public.challenges (id, tenant_id, class_id, week_start, theme, status, release_mode) values
  ('60000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-0000000000a1',
   app.week_start_of(current_date + 14), 'Environment', 'running', 'all_at_publish');

insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at, min_words) values
  ('70000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
   app.week_start_of(current_date + 14), 'writing', 'Task 2 essay', 'text_or_photo', 40,
   (app.week_start_of(current_date + 14)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now(), 5),
  ('70000000-0000-0000-0000-0000000000e2', '10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
   app.week_start_of(current_date + 14) + 1, 'vocabulary', 'Flashcards', 'self_mark', 15,
   ((app.week_start_of(current_date + 14) + 1)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now(), null);
insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at) values
  ('70000000-0000-0000-0000-0000000000e3', '10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
   app.week_start_of(current_date + 14) + 2, 'speaking', 'Part 2', 'audio', 10,
   ((app.week_start_of(current_date + 14) + 2)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', null);

do $$ begin perform app.ensure_submissions('70000000-0000-0000-0000-0000000000e1'); end $$;
do $$ begin perform app.ensure_submissions('70000000-0000-0000-0000-0000000000e2'); end $$;

grant usage on schema public to authenticated;
grant all on all tables in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- Constraint checks (BR-01, BR-04, BR-05, FR-J01, BR-12)
-- ---------------------------------------------------------------------------
do $$ begin
  begin
    insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at)
    values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
            app.week_start_of(current_date + 14) + 6, 'vocabulary', 'Sunday task', 'self_mark', 10, now() + interval '15 days');
    raise exception 'FAIL BR-01: Sunday task accepted';
  exception when check_violation then null; end;

  begin
    insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at)
    values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
            app.week_start_of(current_date + 14), 'writing', 'Self-marked writing', 'self_mark', 10,
            (app.week_start_of(current_date + 14)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh');
    raise exception 'FAIL BR-04: writing with self_mark accepted';
  exception when check_violation then null; end;

  begin
    insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at)
    values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
            app.week_start_of(current_date + 14) + 5, 'vocabulary', 'Late due', 'self_mark', 10,
            ((app.week_start_of(current_date + 14) + 6)::timestamp + time '12:01') at time zone 'Asia/Ho_Chi_Minh');
    raise exception 'FAIL BR-05: due after cutoff accepted';
  exception when check_violation then null; end;

  -- due exactly at cutoff is allowed
  insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at)
  values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-0000000000a1',
          app.week_start_of(current_date + 14) + 5, 'vocabulary', 'Due at cutoff', 'self_mark', 10,
          ((app.week_start_of(current_date + 14) + 6)::timestamp + time '12:00') at time zone 'Asia/Ho_Chi_Minh');

  begin
    insert into public.assessments (tenant_id, student_id, kind, taken_on, overall)
    values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', 'baseline', current_date, 6.25);
    raise exception 'FAIL FR-J01: band 6.25 accepted';
  exception when check_violation then null; end;
  begin
    insert into public.assessments (tenant_id, student_id, kind, taken_on, overall)
    values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', 'baseline', current_date, 9.5);
    raise exception 'FAIL FR-J01: band 9.5 accepted';
  exception when check_violation then null; end;
  insert into public.assessments (tenant_id, student_id, kind, taken_on, overall, reading)
  values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', 'baseline', current_date, 5.5, 0);

  -- BR-05 classification boundaries (Asia/Ho_Chi_Minh, week of 2026-12-07)
  assert app.week_cutoff('10000000-0000-0000-0000-00000000000a', '2026-12-07') = '2026-12-13 05:00:00+00', 'cutoff = Sun 12:00 +07';
  assert app.classify_submission('not_started', 'text_or_photo', '2026-12-07 16:59+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'submitted', 'on due = submitted';
  assert app.classify_submission('in_progress', 'text_or_photo', '2026-12-07 17:00+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'late', 'after due = late';
  assert app.classify_submission('not_started', 'audio', '2026-12-13 04:59+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'late', 'before cutoff = late';
  assert app.classify_submission('not_started', 'audio', '2026-12-13 05:00+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'missed', 'at cutoff = missed';
  assert app.classify_submission('submitted', 'text_or_photo', '2026-12-09 00:00+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'submitted', 'resubmission keeps on-time';
  assert app.classify_submission('not_started', 'self_mark', '2026-12-08 00:00+00', '2026-12-07 16:59+00', '2026-12-13 05:00+00') = 'self_marked', 'self mark';
end $$;

-- Max 2 active guardians per student
do $$ begin
  insert into public.guardians (id, tenant_id, full_name) values
    ('50000000-0000-0000-0000-0000000000c2', '10000000-0000-0000-0000-00000000000a', 'G2'),
    ('50000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-00000000000a', 'G3');
  insert into public.guardian_links (tenant_id, student_id, guardian_id)
  values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', '50000000-0000-0000-0000-0000000000c2');
  begin
    insert into public.guardian_links (tenant_id, student_id, guardian_id)
    values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', '50000000-0000-0000-0000-0000000000c3');
    raise exception 'FAIL: third guardian accepted';
  exception when check_violation then null; end;
end $$;

-- ---------------------------------------------------------------------------
-- RLS: tenant B owner sees nothing of tenant A
-- ---------------------------------------------------------------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.tenants) = 1, 'B sees only its tenant';
  assert (select count(*) from public.classes) = 1, 'B sees only its class';
  assert (select count(*) from public.students) = 1, 'B sees only its student';
  assert (select count(*) from public.submissions) = 0, 'B sees no A submissions';
  assert (select count(*) from public.guardians) = 0, 'B sees no A guardians';
  update public.classes set name = 'hacked' where id = '30000000-0000-0000-0000-0000000000a1';
  assert not found, 'B cannot update A class';
  begin
    insert into public.classes (tenant_id, name) values ('10000000-0000-0000-0000-00000000000a', 'intruder');
    raise exception 'FAIL: B inserted into A';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Owner A sees everything in A
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.classes) = 2, 'owner A sees 2 classes';
  assert (select count(*) from public.students) = 2, 'owner A sees 2 students';
  assert (select count(*) from public.guardians) = 3, 'owner A sees guardian contacts';
  assert (select count(*) from public.submissions) = 2, 'owner A sees submissions';
  assert (select count(*) from public.audit_log) > 0, 'owner A reads audit log';
end $$;
reset role;

-- TA (scoped to A1): only A1 data, no guardian contacts, cannot delete classes
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.classes) = 1, 'TA sees only scoped class';
  assert (select count(*) from public.students) = 1, 'TA sees only students of scoped class';
  assert (select count(*) from public.guardians) = 0, 'TA cannot see guardian contacts';
  assert (select count(*) from public.guardian_links) = 0, 'TA cannot see guardian links';
  assert (select count(*) from public.teacher_notes) = 0, 'TA cannot read private notes';
  delete from public.classes where id = '30000000-0000-0000-0000-0000000000a1';
  assert not found, 'TA cannot delete class';
end $$;
reset role;

-- Student 1: own data only (BR-06)
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', true); end $$;
set local role authenticated;
do $$
declare v_status public.submission_status;
begin
  assert (select count(*) from public.students) = 1, 'student sees only self';
  assert (select count(*) from public.classes) = 1, 'student sees only enrolled class';
  assert (select count(*) from public.tasks) = 2, 'student sees only released tasks (not the unreleased speaking task)';
  assert (select count(*) from public.guardians) = 0, 'student cannot read guardian table';
  assert (select count(*) from public.enrollments) = 1, 'student sees own enrolment only';

  begin
    update public.submissions set status = 'graded';
    if found then raise exception 'FAIL: student updated submissions directly'; end if;
  exception when insufficient_privilege then null; end;

  begin
    perform public.self_mark('70000000-0000-0000-0000-0000000000e1');
    raise exception 'FAIL BR-04: self-mark on writing accepted';
  exception when insufficient_privilege then null; end;

  begin
    perform public.submit_work('70000000-0000-0000-0000-0000000000e1', 'too short');
    raise exception 'FAIL BR-04: below min words accepted';
  exception when invalid_parameter_value then null; end;

  v_status := public.submit_work('70000000-0000-0000-0000-0000000000e1', 'Cities should invest more in public transport because');
  assert v_status = 'submitted', 'writing submitted on time, got ' || v_status;
  v_status := public.self_mark('70000000-0000-0000-0000-0000000000e2', 'done 20 cards');
  assert v_status = 'self_marked', 'vocab self-marked';

  begin
    perform public.submit_work('70000000-0000-0000-0000-0000000000e3', null, array['x/y/z/a.webm'], 45);
    raise exception 'FAIL: submitted to unreleased task';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Student 2 cannot see student 1's work
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.submissions) = 0, 'student 2 sees no submissions of student 1';
  assert (select count(*) from public.submission_versions) = 0, 'student 2 sees no versions of student 1';
  assert (select count(*) from public.tasks) = 0, 'student 2 sees no tasks of another class';
  assert (select count(*) from public.assessments) = 0, 'student 2 sees no assessments of student 1';
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- Freeze + report immutability (BR-03, BR-10, BR-12)
-- ---------------------------------------------------------------------------
do $$
declare v_week date := app.week_start_of(current_date + 14);
        v_snap public.weekly_snapshots;
        v_report uuid;
begin
  perform app.freeze_week('10000000-0000-0000-0000-00000000000a', v_week);
  perform app.freeze_week('10000000-0000-0000-0000-00000000000a', v_week); -- idempotent
  select * into v_snap from public.weekly_snapshots where student_id = '40000000-0000-0000-0000-0000000000c1';
  assert (select count(*) from public.weekly_snapshots) = 1, 'one snapshot per student-week even after re-run';
  assert v_snap.assigned = 2 and v_snap.completed = 2 and v_snap.completion_pct = 100, 'completion 2/2';

  insert into public.weekly_reports (id, tenant_id, student_id, week_start, data, body_text, status, sent_at)
  values (gen_random_uuid(), '10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', v_week,
          '{}'::jsonb, 'x', 'sent', now()) returning id into v_report;
  begin
    update public.weekly_reports set teacher_note = 'changed' where id = v_report;
    raise exception 'FAIL BR-12: sent report updated';
  exception when insufficient_privilege then null; end;

  begin
    update public.audit_log set action = 'x';
    raise exception 'FAIL K03: audit log updated';
  exception when insufficient_privilege then null; end;
end $$;

\echo 'rls_and_rules: all assertions passed'
rollback;
