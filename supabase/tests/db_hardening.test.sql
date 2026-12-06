-- DB audit hardening (migrations 20261205000100..000800): error catalog, revocation + tenant status,
-- BR-02 state machine, integrity rules, class-scoped roles, role views, files/consents, least-privilege grants.
\set QUIET on
begin;

-- ---------------------------------------------------------------------------------------------
-- Fixtures (superuser). Tenant E: owner e1, assistant e2 (scoped E1), teacher e3 (leads E2),
-- minor student S4 (E1 + E2), adult student S5 (E1).
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'owner-e@test.local'), ('00000000-0000-0000-0000-0000000000e2', 'ta-e@test.local'),
  ('00000000-0000-0000-0000-0000000000e3', 'teacher-e@test.local'), ('00000000-0000-0000-0000-0000000000e4', 's4@test.local'),
  ('00000000-0000-0000-0000-0000000000e5', 's5@test.local');
insert into public.tenants (id, name) values ('10000000-0000-0000-0000-0000000000e0', 'Tenant E');
insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, '10000000-0000-0000-0000-0000000000e0', v.uid::uuid, r.id, false -- class_scoped deliberately false
from (values
  ('20000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', 'owner'),
  ('20000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e2', 'assistant'),
  ('20000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e3', 'teacher'),
  ('20000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000e4', 'student'),
  ('20000000-0000-0000-0000-0000000000e5', '00000000-0000-0000-0000-0000000000e5', 'student')
) v(id, uid, role_key) join public.roles r on r.key = v.role_key and r.tenant_id is null;
insert into public.classes (id, tenant_id, name, lead_membership_id) values
  ('30000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-0000000000e0', 'E1', null),
  ('30000000-0000-0000-0000-0000000000e2', '10000000-0000-0000-0000-0000000000e0', 'E2', '20000000-0000-0000-0000-0000000000e3');
insert into public.membership_class_scopes values ('20000000-0000-0000-0000-0000000000e2', '30000000-0000-0000-0000-0000000000e1');
insert into public.students (id, tenant_id, user_id, full_name, birth_year, email) values
  ('40000000-0000-0000-0000-0000000000e4', '10000000-0000-0000-0000-0000000000e0', '00000000-0000-0000-0000-0000000000e4', 'Minh', 2010, 's4@test.local'),
  ('40000000-0000-0000-0000-0000000000e5', '10000000-0000-0000-0000-0000000000e0', '00000000-0000-0000-0000-0000000000e5', 'Lan', 1990, null);
insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-0000000000e0', '30000000-0000-0000-0000-0000000000e1', '40000000-0000-0000-0000-0000000000e4', '2026-01-01'),
  ('10000000-0000-0000-0000-0000000000e0', '30000000-0000-0000-0000-0000000000e2', '40000000-0000-0000-0000-0000000000e4', '2026-01-01'),
  ('10000000-0000-0000-0000-0000000000e0', '30000000-0000-0000-0000-0000000000e1', '40000000-0000-0000-0000-0000000000e5', '2026-01-01');
insert into public.guardians (id, tenant_id, full_name, phone) values
  ('50000000-0000-0000-0000-0000000000e4', '10000000-0000-0000-0000-0000000000e0', 'Mẹ Minh', '+84900000004'),
  ('50000000-0000-0000-0000-0000000000f4', '10000000-0000-0000-0000-0000000000e0', 'Bố Minh', '0900 000 005'),
  ('50000000-0000-0000-0000-0000000000e5', '10000000-0000-0000-0000-0000000000e0', 'Chồng Lan', '+84900000006');
insert into public.guardian_links (id, tenant_id, student_id, guardian_id, consent_at, consent_record) values
  ('51000000-0000-0000-0000-0000000000e4', '10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e4', '50000000-0000-0000-0000-0000000000e4', now(), jsonb_build_object('via', 'test', 'at', now())),
  ('51000000-0000-0000-0000-0000000000f4', '10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e4', '50000000-0000-0000-0000-0000000000f4', null, null),
  ('51000000-0000-0000-0000-0000000000e5', '10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e5', '50000000-0000-0000-0000-0000000000e5', now(), jsonb_build_object('via', 'test', 'at', now()));
insert into public.challenges (id, tenant_id, class_id, week_start, theme, status) values
  ('60000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-0000000000e0', '30000000-0000-0000-0000-0000000000e1', app.week_start_of(current_date + 14), 'Env', 'running'),
  ('60000000-0000-0000-0000-0000000000e2', '10000000-0000-0000-0000-0000000000e0', '30000000-0000-0000-0000-0000000000e2', app.week_start_of(current_date + 14), 'Env', 'running');
insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at) values
  ('70000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-0000000000e0', '60000000-0000-0000-0000-0000000000e1', app.week_start_of(current_date + 14),
   'writing', 'Essay E1', 'text_or_photo', 30, (app.week_start_of(current_date + 14)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now()),
  ('70000000-0000-0000-0000-0000000000e2', '10000000-0000-0000-0000-0000000000e0', '60000000-0000-0000-0000-0000000000e1', app.week_start_of(current_date + 14),
   'self_study', 'Review E1', 'self_mark', 15, (app.week_start_of(current_date + 14)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now()),
  ('70000000-0000-0000-0000-0000000000e3', '10000000-0000-0000-0000-0000000000e0', '60000000-0000-0000-0000-0000000000e2', app.week_start_of(current_date + 14),
   'writing', 'Essay E2', 'text_or_photo', 30, (app.week_start_of(current_date + 14)::timestamp + time '23:59') at time zone 'Asia/Ho_Chi_Minh', now());
do $$ begin
  perform app.ensure_submissions('70000000-0000-0000-0000-0000000000e1');
  perform app.ensure_submissions('70000000-0000-0000-0000-0000000000e2');
  perform app.ensure_submissions('70000000-0000-0000-0000-0000000000e3');
end $$;
grant usage on schema public, app to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Item 4: error catalog
-- ---------------------------------------------------------------------------------------------
do $$ begin
  begin
    perform app.raise_error('task.due_after_cutoff', '{"x":1}');
    raise exception 'FAIL: raise_error did not raise';
  exception when check_violation then assert sqlerrm = 'task.due_after_cutoff', sqlerrm; end;
  begin
    perform app.raise_error('no.such_code');
    raise exception 'FAIL: unknown code accepted';
  exception when internal_error then null; end;
  assert (select count(*) from public.error_catalog where sqlstate !~ '^[0-9A-Z]{5}$') = 0, 'sqlstates well-formed';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Item 6: scoping comes from the role; a lead teacher is put in scope automatically
-- ---------------------------------------------------------------------------------------------
do $$ begin
  assert (select class_scoped from public.memberships where id = '20000000-0000-0000-0000-0000000000e2'), 'assistant forced class-scoped';
  assert (select class_scoped from public.memberships where id = '20000000-0000-0000-0000-0000000000e3'), 'teacher forced class-scoped';
  assert not (select class_scoped from public.memberships where id = '20000000-0000-0000-0000-0000000000e1'), 'owner tenant-wide';
  assert exists (select 1 from public.membership_class_scopes where membership_id = '20000000-0000-0000-0000-0000000000e3'
                 and class_id = '30000000-0000-0000-0000-0000000000e2'), 'lead teacher scoped to E2';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Student work (S4): files must sit in the submission folder (item 7); views (item 2)
-- ---------------------------------------------------------------------------------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e4', true); end $$;
set local role authenticated;
do $$ declare v_sub uuid; v_status public.submission_status; begin
  v_sub := public.save_draft('70000000-0000-0000-0000-0000000000e1', 'draft');
  begin
    perform public.submit_work('70000000-0000-0000-0000-0000000000e1', null, array['10000000-0000-0000-0000-0000000000e0/someone-else/x.jpg']);
    raise exception 'FAIL: path outside the submission folder accepted';
  exception when insufficient_privilege then assert sqlerrm = 'file.path_outside_folder', sqlerrm; end;
  v_status := public.submit_work('70000000-0000-0000-0000-0000000000e1', null,
    array['10000000-0000-0000-0000-0000000000e0/40000000-0000-0000-0000-0000000000e4/' || v_sub || '/photo.jpg']);
  assert v_status = 'submitted', format('submitted, got %s', v_status);
  assert public.self_mark('70000000-0000-0000-0000-0000000000e2') = 'self_marked', 'self-mark on self-study';
  assert (select count(*) from public.v_my_tasks) = 3, 'student view: own released tasks in E1 + E2';
  assert (select count(*) from public.v_my_tasks where status = 'submitted') = 1;
  assert (select count(*) from public.v_my_grades) = 0;
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.submission_files f join public.submission_versions v on v.id = f.version_id
           join public.submissions s on s.id = v.submission_id where s.student_id = '40000000-0000-0000-0000-0000000000e4') = 1, 'one file row';
  assert not exists (select 1 from information_schema.columns where table_name = 'v_staff_students' and column_name in ('email', 'phone')),
    'staff roster view has no contact columns';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Owner (e1): BR-02 state machine for direct updates, grades (item 5), audit, settings, tenant status
-- ---------------------------------------------------------------------------------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true); end $$;
set local role authenticated;
do $$ declare v_sub uuid; v_written uuid; v_new uuid; begin
  select id into v_sub from public.submissions where task_id = '70000000-0000-0000-0000-0000000000e3' and student_id = '40000000-0000-0000-0000-0000000000e4';
  select id into v_written from public.submissions where task_id = '70000000-0000-0000-0000-0000000000e1' and student_id = '40000000-0000-0000-0000-0000000000e4';
  assert (select count(*) from public.classes) = 2, 'owner sees every class';

  begin
    update public.submissions set status = 'submitted' where id = v_sub;
    raise exception 'FAIL BR-02: staff marked work submitted without evidence';
  exception when insufficient_privilege then assert sqlerrm = 'submission.client_update_forbidden', sqlerrm; end;
  begin
    update public.submissions set evidence_at = now() - interval '1 day' where id = v_written;
    raise exception 'FAIL: staff rewrote evidence_at';
  exception when insufficient_privilege then null; end;

  update public.submissions set status = 'excused' where id = v_sub;
  assert (select status = 'excused' and excused_by = '00000000-0000-0000-0000-0000000000e1' from public.submissions where id = v_sub), 'excused with actor';
  update public.submissions set status = 'late' where id = v_sub; -- client asks for 'late'; the DB recomputes
  assert (select status from public.submissions where id = v_sub) = 'not_started', 'un-excuse recomputed from evidence';

  begin
    insert into public.grades (tenant_id, submission_id, criteria, overall) values
      ('10000000-0000-0000-0000-0000000000e0', v_sub, '{"TA":6,"CC":6,"LR":6,"GRA":6}', 6);
    raise exception 'FAIL FR-F02: graded work that was never handed in';
  exception when check_violation then assert sqlerrm = 'grade.not_gradable', sqlerrm; end;
  begin
    insert into public.grades (tenant_id, submission_id, criteria, overall) values
      ('10000000-0000-0000-0000-0000000000e0', v_written, '{"TA":6,"CC":6.5,"LR":6,"GRA":6}', 7);
    raise exception 'FAIL FR-F02: overall does not match criteria';
  exception when check_violation then assert sqlerrm = 'grade.criteria_invalid', sqlerrm; end;
  begin
    insert into public.grades (tenant_id, submission_id, criteria, overall) values
      ('10000000-0000-0000-0000-0000000000e0', v_written, '{"TA":6,"CC":6.5,"LR":6}', 6);
    raise exception 'FAIL FR-F02: missing criterion accepted';
  exception when check_violation then null; end;
  -- mean 6.125 → IELTS rounding → 6.0
  insert into public.grades (tenant_id, submission_id, criteria, overall, comment) values
    ('10000000-0000-0000-0000-0000000000e0', v_written, '{"TA":6,"CC":6.5,"LR":6,"GRA":6}', 6, 'ok');
  assert (select status from public.submissions where id = v_written) = 'graded';
  begin
    update public.submissions set status = 'excused' where id = v_written;
    update public.submissions set status = 'not_started' where id = v_written;
    assert (select status from public.submissions where id = v_written) = 'submitted', 'un-excuse keeps the evidence status';
  end;

  -- INSERT ... RETURNING is what supabase-js .insert().select() sends (createClass, addStudents, addGuardian).
  insert into public.classes (tenant_id, name) values ('10000000-0000-0000-0000-0000000000e0', 'E9 owner') returning id into v_new;
  insert into public.students (tenant_id, full_name) values ('10000000-0000-0000-0000-0000000000e0', 'Mới') returning id into v_new;
  insert into public.guardians (tenant_id, full_name) values ('10000000-0000-0000-0000-0000000000e0', 'PH') returning id into v_new;

  insert into public.teacher_notes (tenant_id, student_id, body, author_id) values
    ('10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e4', 'private: family issue', auth.uid());

  begin
    update public.tenants set status = 'closed' where id = '10000000-0000-0000-0000-0000000000e0';
    raise exception 'FAIL: client changed tenant status';
  exception when insufficient_privilege then null; end;
  begin
    update public.tenants set settings = settings || '{"reminderTimes": {"morning": "07:00", "evening": "23:00"}}'
     where id = '10000000-0000-0000-0000-0000000000e0';
    raise exception 'FAIL BR-08: reminder inside the hard quiet hours accepted';
  exception when check_violation then assert sqlerrm = 'settings.invalid', sqlerrm; end;
  begin
    update public.tenants set settings = settings || '{"maxRemindersPerDay": 3}' where id = '10000000-0000-0000-0000-0000000000e0';
    raise exception 'FAIL BR-08: 3 reminders a day accepted';
  exception when check_violation then null; end;
  update public.tenants set settings = settings || '{"reminderTimes": {"morning": "07:30", "evening": "21:00"}}'
   where id = '10000000-0000-0000-0000-0000000000e0';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from public.audit_log where entity = 'grades' and after ->> 'student_id' = '40000000-0000-0000-0000-0000000000e4'), 'grade audited with student_id';
  assert exists (select 1 from public.audit_log where entity = 'submissions' and action = 'excuse'), 'excusal audited';
  assert exists (select 1 from public.audit_log where entity = 'teacher_notes' and not (after ? 'body')), 'note audited without body';
  assert not exists (select 1 from public.audit_log where entity = 'teacher_notes' and after::text like '%family issue%'), 'note body never in audit';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Assistant (e2, scoped E1) and teacher (e3, scoped E2): class isolation (item 6)
-- ---------------------------------------------------------------------------------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e2', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.classes) = 1, 'TA sees only E1';
  assert (select count(*) from public.submissions where student_id = '40000000-0000-0000-0000-0000000000e4') = 2,
    'TA sees S4''s work in E1 only, not in E2';
  assert (select count(*) from public.guardians) = 0, 'TA never sees guardian contacts';
end $$;
reset role;

do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e3', true); end $$;
set local role authenticated;
do $$ declare v_id uuid; begin
  assert (select count(*) from public.classes) = 1, 'teacher sees only own class E2';
  assert (select count(*) from public.students) = 1, 'teacher sees only students of E2';
  assert (select count(*) from public.v_staff_students) = 1;
  assert (select count(*) from public.guardians) = 2, 'teacher sees guardians of own students only (S4 has 2)';
  assert (select count(*) from public.teacher_notes) = 1, 'teacher sees notes of own students';
  assert (select count(*) from public.submissions) = 1, 'teacher sees only E2 work';
  -- INSERT ... RETURNING (supabase-js .insert().select()) must show the creator their new class (20261205000900).
  insert into public.classes (tenant_id, name) values ('10000000-0000-0000-0000-0000000000e0', 'E3 new') returning id into v_id;
  assert v_id is not null, 'teacher sees the class they just created';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from public.classes c join public.membership_class_scopes s on s.class_id = c.id
                  where c.name = 'E3 new' and c.lead_membership_id = '20000000-0000-0000-0000-0000000000e3'
                    and s.membership_id = '20000000-0000-0000-0000-0000000000e3'), 'class created by a teacher is in their scope';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Item 5: consent before delivery, snapshot ranges; item 7: consent history is append-only
-- ---------------------------------------------------------------------------------------------
do $$ begin
  insert into public.weekly_reports (id, tenant_id, student_id, week_start, data, body_text) values
    ('90000000-0000-0000-0000-0000000000e4', '10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e4', app.week_start_of(current_date + 14), '{}', 'x'),
    ('90000000-0000-0000-0000-0000000000e5', '10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e5', app.week_start_of(current_date + 14), '{}', 'x');
  insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel) values
    ('10000000-0000-0000-0000-0000000000e0', '90000000-0000-0000-0000-0000000000e4', '51000000-0000-0000-0000-0000000000e4', 'zalo');
  begin
    insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel) values
      ('10000000-0000-0000-0000-0000000000e0', '90000000-0000-0000-0000-0000000000e4', '51000000-0000-0000-0000-0000000000f4', 'zalo');
    raise exception 'FAIL SEC-03: delivery to a guardian without consent';
  exception when check_violation then assert sqlerrm = 'report.consent_required', sqlerrm; end;
  begin
    insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel) values
      ('10000000-0000-0000-0000-0000000000e0', '90000000-0000-0000-0000-0000000000e5', '51000000-0000-0000-0000-0000000000e5', 'zalo');
    raise exception 'FAIL BR-09: delivery to the guardian of an adult who did not opt in';
  exception when check_violation then null; end;
  insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel) values
    ('10000000-0000-0000-0000-0000000000e0', '90000000-0000-0000-0000-0000000000e5', null, 'zalo'); -- own copy always allowed

  begin
    insert into public.weekly_snapshots (tenant_id, student_id, class_id, week_start, assigned, excused, completed, on_time, completion_pct, on_time_pct)
    values ('10000000-0000-0000-0000-0000000000e0', '40000000-0000-0000-0000-0000000000e4', '30000000-0000-0000-0000-0000000000e1',
            app.week_start_of(current_date + 14), 2, 0, 3, 0, 150, 0);
    raise exception 'FAIL BR-03: completed > assigned accepted';
  exception when check_violation then null; end;

  assert exists (select 1 from public.guardian_consent_events where guardian_link_id = '51000000-0000-0000-0000-0000000000e4' and event = 'given');
  update public.guardian_links set revoked_at = now() where id = '51000000-0000-0000-0000-0000000000f4';
  assert exists (select 1 from public.guardian_consent_events where guardian_link_id = '51000000-0000-0000-0000-0000000000f4' and event = 'link_revoked');
  begin
    update public.guardian_consent_events set record = '{}';
    raise exception 'FAIL: consent history edited';
  exception when insufficient_privilege then null; end;
  begin
    update public.guardian_links set consent_at = now(), consent_record = '{"via":"x"}' where id = '51000000-0000-0000-0000-0000000000f4';
    raise exception 'FAIL: consent without "at" accepted';
  exception when check_violation then null; end;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Item 1: revoking a student, and suspending a tenant when its last owner goes
-- ---------------------------------------------------------------------------------------------
update public.memberships set status = 'removed' where id = '20000000-0000-0000-0000-0000000000e4';
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e4', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.students) = 0, 'removed student sees no student row';
  assert (select count(*) from public.classes) = 0, 'removed student sees no class';
  assert (select count(*) from public.v_my_tasks) = 0, 'removed student sees no task';
  begin
    perform public.save_draft('70000000-0000-0000-0000-0000000000e1', 'x');
    raise exception 'FAIL: removed student saved work';
  exception when insufficient_privilege then assert sqlerrm = 'task.not_available', sqlerrm; end;
end $$;
reset role;
do $$ begin
  assert public.hw_student_context('70000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e4') is null,
    'service RPC also ignores a removed student';
end $$;
update public.memberships set status = 'active' where id = '20000000-0000-0000-0000-0000000000e4';

update public.memberships set status = 'removed' where id = '20000000-0000-0000-0000-0000000000e1';
do $$ begin
  assert (select status = 'suspended' and status_reason = 'no_active_owner' from public.tenants where id = '10000000-0000-0000-0000-0000000000e0'),
    'tenant suspended when its last owner is removed';
  assert not exists (select 1 from public.job_tenants() where id = '10000000-0000-0000-0000-0000000000e0'), 'no jobs for a suspended tenant';
end $$;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e5', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.students) = 0, 'students of a suspended tenant lose access';
  assert (select count(*) from public.my_contexts()) = 0, 'suspended tenant disappears from the app';
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e2', true); end $$;
set local role authenticated;
do $$ begin assert (select count(*) from public.classes) = 0, 'staff of a suspended tenant lose access'; end $$;
reset role;
update public.memberships set status = 'active' where id = '20000000-0000-0000-0000-0000000000e1';
do $$ begin
  assert (select status from public.tenants where id = '10000000-0000-0000-0000-0000000000e0') = 'active', 'owner back ⇒ tenant active';
end $$;

-- ---------------------------------------------------------------------------------------------
-- Item 3: grants
-- ---------------------------------------------------------------------------------------------
set local role anon;
do $$ begin
  begin
    perform count(*) from public.students;
    raise exception 'FAIL: anon read a table';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true); end $$;
set local role authenticated;
do $$ begin
  begin
    truncate public.audit_log;
    raise exception 'FAIL: authenticated truncated a table';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.job_runs;
    raise exception 'FAIL: client read job_runs';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

\echo 'db_hardening: all assertions passed'
rollback;
