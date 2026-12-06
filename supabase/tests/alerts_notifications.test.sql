-- BR-11 alert API + digest (FR-G04), BR-10 review reminder, FR-F04 graded batching, notification
-- dispatch leases, FR-K02 deletion with audit redaction.
\set QUIET on
begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000b2', null),
  ('00000000-0000-0000-0000-0000000000b3', 'student@example.test');
insert into public.tenants (id, name) values ('10000000-0000-0000-0000-00000000000b', 'Tenant B');
insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, '10000000-0000-0000-0000-00000000000b', v.uid::uuid, r.id, v.scoped
from (values
  ('20000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000b2', 'assistant', true),
  ('20000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000b3', 'student', false)
) v(id, uid, role_key, scoped)
join public.roles r on r.key = v.role_key and r.tenant_id is null;
insert into public.classes (id, tenant_id, name) values
  ('30000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', 'B1'),
  ('30000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-00000000000b', 'B2');
insert into public.membership_class_scopes values ('20000000-0000-0000-0000-0000000000b2', '30000000-0000-0000-0000-0000000000b1');
insert into public.students (id, tenant_id, user_id, full_name, birth_year) values
  ('40000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b3', 'Lan', 2010),
  ('40000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-00000000000b', null, 'Huy', 2010);
insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-0000000000b1', '40000000-0000-0000-0000-0000000000b1', '2026-01-01'),
  ('10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-0000000000b2', '40000000-0000-0000-0000-0000000000b2', '2026-01-01');
insert into public.guardians (id, tenant_id, full_name, phone) values
  ('50000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', 'Mẹ Lan', '+84900000001');
insert into public.guardian_links (id, tenant_id, student_id, guardian_id) values
  ('51000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b1', '50000000-0000-0000-0000-0000000000b1');
insert into public.challenges (id, tenant_id, class_id, week_start, theme, status) values
  ('60000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-0000000000b1', '2026-12-07', 'Env', 'running'),
  ('60000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-00000000000b', '30000000-0000-0000-0000-0000000000b2', '2026-12-07', 'Env', 'draft');
insert into public.tasks (id, tenant_id, challenge_id, task_date, skill, title, evidence_type, est_minutes, due_at, released_at) values
  ('70000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '60000000-0000-0000-0000-0000000000b1', '2026-12-07', 'writing', 'Essay 1', 'text_or_photo', 30, '2026-12-07 16:59:00+00', now()),
  ('70000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-00000000000b', '60000000-0000-0000-0000-0000000000b1', '2026-12-08', 'speaking', 'Talk 1', 'audio', 30, '2026-12-08 16:59:00+00', now()),
  ('70000000-0000-0000-0000-0000000000b3', '10000000-0000-0000-0000-00000000000b', '60000000-0000-0000-0000-0000000000b1', '2026-12-09', 'writing', 'Essay 2', 'text_or_photo', 30, '2026-12-09 16:59:00+00', null),
  ('70000000-0000-0000-0000-0000000000b4', '10000000-0000-0000-0000-00000000000b', '60000000-0000-0000-0000-0000000000b2', '2026-12-07', 'writing', 'Draft only', 'text_or_photo', 30, '2026-12-07 16:59:00+00', now());
insert into public.submissions (id, tenant_id, task_id, student_id, status, evidence_at) values
  ('80000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-00000000000b', '70000000-0000-0000-0000-0000000000b1', '40000000-0000-0000-0000-0000000000b1', 'submitted', now()),
  ('80000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-00000000000b', '70000000-0000-0000-0000-0000000000b2', '40000000-0000-0000-0000-0000000000b1', 'submitted', now());

-- Alert candidates: released tasks of non-draft challenges, up to the local date.
do $$ declare v_n int; begin
  select count(*) into v_n from public.job_alert_candidates('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-12');
  assert v_n = 2, format('two released tasks of a running challenge, got %s', v_n);
  select count(*) into v_n from public.job_alert_candidates('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-07');
  assert v_n = 1, 'only tasks up to the local date';
  assert (select status from public.job_alert_candidates('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-07')) = 'submitted';
end $$;

-- BR-11 cap: one alert per kind per student per week.
do $$ begin
  assert public.job_record_alert('10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b1',
    '30000000-0000-0000-0000-0000000000b1', 'consecutive_missed', '2026-12-07', '{"days":["2026-12-08","2026-12-09"]}');
  assert not public.job_record_alert('10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b1',
    '30000000-0000-0000-0000-0000000000b1', 'consecutive_missed', '2026-12-07', '{}'), 'second alert of the same kind is dropped';
  assert public.job_record_alert('10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b2',
    '30000000-0000-0000-0000-0000000000b2', 'low_completion', '2026-12-07', '{"rate":20}');
end $$;

-- FR-G04 digest: owner sees both alerts, the class-scoped TA only the B1 one; no scores in the payload.
do $$ declare v_owner jsonb; v_ta jsonb; begin
  assert public.job_teacher_digest('10000000-0000-0000-0000-00000000000b', '2026-12-10') = 2, 'one digest per staff member';
  select payload into v_owner from public.notifications where dedupe_key = 'teacher_digest:00000000-0000-0000-0000-0000000000b1:2026-12-10';
  select payload into v_ta from public.notifications where dedupe_key = 'teacher_digest:00000000-0000-0000-0000-0000000000b2:2026-12-10';
  assert (v_owner ->> 'count')::int = 2, 'owner digest bundles both alerts';
  assert (v_ta ->> 'count')::int = 1 and v_ta #>> '{items,0,student}' = 'Lan', 'TA digest is limited to the scoped class';
  assert v_owner::text not like '%rate%', 'digest carries no figures';
  assert not exists (select 1 from public.teacher_alerts where tenant_id = '10000000-0000-0000-0000-00000000000b' and digested_at is null);
  assert public.job_teacher_digest('10000000-0000-0000-0000-00000000000b', '2026-12-10') = 0, 'idempotent';
end $$;

-- BR-10 review reminder only while drafts remain.
do $$ begin
  assert public.job_review_reminder('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-13') = 0, 'no drafts → no reminder';
  insert into public.weekly_reports (tenant_id, student_id, week_start, data, body_text)
  values ('10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b1', '2026-12-07', '{}', 'x');
  assert public.job_review_reminder('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-13') = 1, 'owner only (TA lacks report.review)';
  assert public.job_review_reminder('10000000-0000-0000-0000-00000000000b', '2026-12-07', '2026-12-13') = 0, 'idempotent';
end $$;

-- FR-F04: grades of a day are batched into one notification without the score.
do $$ declare v_n int; v_payload jsonb; begin
  insert into public.grades (tenant_id, submission_id, criteria, overall, comment) values
    ('10000000-0000-0000-0000-00000000000b', '80000000-0000-0000-0000-0000000000b1', '{"TA":6.5,"CC":6.5,"LR":6.5,"GRA":6.5}', 6.5, 'Good');
  insert into public.grades (tenant_id, submission_id, criteria, overall) values
    ('10000000-0000-0000-0000-00000000000b', '80000000-0000-0000-0000-0000000000b2', '{"FC":7,"LR":7,"GRA":7,"P":7}', 7.0);
  select count(*), max(payload::text)::jsonb into v_n, v_payload from public.notifications
   where kind = 'graded' and student_id = '40000000-0000-0000-0000-0000000000b1';
  assert v_n = 1, format('one graded notice per day, got %s', v_n);
  assert (v_payload ->> 'count')::int = 2, 'second grade joins the batch';
  assert v_payload::text not like '%6.5%' and v_payload::text not like '%7.0%', 'no scores (FR-G02)';
end $$;

-- Dispatch: claim leases rows and skips reminder counters; a sent graded notice pushes the next grade to tomorrow.
do $$ declare v_rec record; v_n int; begin
  insert into public.notifications (tenant_id, student_id, channel, kind, local_date, dedupe_key, scheduled_for)
  values ('10000000-0000-0000-0000-00000000000b', '40000000-0000-0000-0000-0000000000b1', 'zalo', 'reminder_morning', '2026-12-10', 'rem:x', now() - interval '1 hour');
  update public.notifications set scheduled_for = now() - interval '1 minute' where kind = 'graded';
  select count(*) into v_n from public.notif_claim(50, 60) c where c.kind like 'reminder%';
  assert v_n = 0, 'reminder counters are never dispatched here';
  select count(*) into v_n from public.notif_claim(50, 60);
  assert v_n = 0, 'leased rows are not claimed twice';
  update public.notifications set locked_until = null;
  select * into v_rec from public.notif_claim(50, 60) c where c.kind = 'graded';
  assert v_rec.email = 'student@example.test', 'student email comes from auth.users';
  perform public.notif_result(v_rec.id, 'deferred', null, now() + interval '9 hours');
  assert (select attempts from public.notifications where id = v_rec.id) = 0, 'deferral is not an attempt';
  perform public.notif_result(v_rec.id, 'retry', null, now() - interval '1 second', 'push 500');
  assert (select attempts from public.notifications where id = v_rec.id) = 1;
  perform public.notif_result(v_rec.id, 'sent', 'email');
  assert (select status from public.notifications where id = v_rec.id) = 'sent';
  begin
    perform public.notif_result(v_rec.id, 'bogus');
    raise exception 'FAIL: unknown outcome accepted';
  exception when invalid_parameter_value then null; end;

  insert into public.submissions (id, tenant_id, task_id, student_id, status, evidence_at) values
    ('80000000-0000-0000-0000-0000000000b3', '10000000-0000-0000-0000-00000000000b', '70000000-0000-0000-0000-0000000000b3', '40000000-0000-0000-0000-0000000000b1', 'submitted', now());
  insert into public.grades (tenant_id, submission_id, comment) values
    ('10000000-0000-0000-0000-00000000000b', '80000000-0000-0000-0000-0000000000b3', 'ok');
  select count(*) into v_n from public.notifications where kind = 'graded' and status = 'pending'
     and local_date = (now() at time zone 'Asia/Ho_Chi_Minh')::date + 1;
  assert v_n = 1, 'after today''s notice went out, later grades wait for tomorrow''s batch';
end $$;

-- Client roles cannot call any of the service functions.
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true); end $$;
set local role authenticated;
do $$ begin
  begin perform public.notif_claim(1, 1); raise exception 'FAIL: notif_claim';
  exception when insufficient_privilege then null; end;
  begin perform public.job_teacher_digest('10000000-0000-0000-0000-00000000000b', '2026-12-10'); raise exception 'FAIL: digest';
  exception when insufficient_privilege then null; end;
  begin perform public.delete_student_data('40000000-0000-0000-0000-0000000000b1', null, 0); raise exception 'FAIL: delete';
  exception when insufficient_privilege then null; end;
  -- The redaction switch does nothing for a client role.
  perform set_config('app.allow_redaction', 'on', true);
  begin
    update public.audit_log set before = null;
    -- no update policy: zero rows touched is also acceptable
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- FR-K02: deletion removes the student, a sent report, orphan guardian, membership, and redacts the audit trail.
do $$ declare v_log uuid; begin
  perform set_config('app.allow_redaction', 'off', true); -- the client block above turned it on in this transaction
  update public.weekly_reports set status = 'sent' where student_id = '40000000-0000-0000-0000-0000000000b1';
  begin
    delete from public.weekly_reports where student_id = '40000000-0000-0000-0000-0000000000b1';
    raise exception 'FAIL: sent report deleted outside erasure';
  exception when insufficient_privilege then null; end;
  begin
    update public.audit_log set before = null where tenant_id = '10000000-0000-0000-0000-00000000000b';
    raise exception 'FAIL: audit log edited outside erasure';
  exception when insufficient_privilege then null; end;

  v_log := public.delete_student_data('40000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', 3);
  assert v_log is not null;
  assert not exists (select 1 from public.students where id = '40000000-0000-0000-0000-0000000000b1');
  assert not exists (select 1 from public.weekly_reports where student_id = '40000000-0000-0000-0000-0000000000b1');
  assert not exists (select 1 from public.guardians where id = '50000000-0000-0000-0000-0000000000b1'), 'orphan guardian removed';
  assert not exists (select 1 from public.memberships where id = '20000000-0000-0000-0000-0000000000b3'), 'student membership removed';
  assert exists (select 1 from public.students where id = '40000000-0000-0000-0000-0000000000b2'), 'other students untouched';
  assert not exists (select 1 from public.audit_log where tenant_id = '10000000-0000-0000-0000-00000000000b'
                      and (before::text like '%Lan%' or after::text like '%Lan%' or before::text like '%+849%' or after::text like '%+849%')),
         'no personal data left in the audit trail';
  assert exists (select 1 from public.audit_log where entity_id = '40000000-0000-0000-0000-0000000000b1'), 'audit rows themselves are kept';
  assert (select files_deleted from public.deletion_log where id = v_log) = 3;
  assert (select backups_expire_at - deleted_at from public.deletion_log where id = v_log) = interval '30 days';
  assert public.delete_student_data('40000000-0000-0000-0000-0000000000b1', null, 0) is null, 'second call is a no-op';
  begin
    update public.audit_log set before = null where tenant_id = '10000000-0000-0000-0000-00000000000b';
    raise exception 'FAIL: redaction switch left on';
  exception when insufficient_privilege then null; end;
end $$;

\echo 'alerts_notifications: all assertions passed'
rollback;
