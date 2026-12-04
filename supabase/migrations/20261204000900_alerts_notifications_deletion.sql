-- BR-11 alert job API + 07:00 digest (FR-G04), BR-10 review reminder, FR-F04 graded notifications
-- (batched ≤ 1/day), notification dispatch API for web push / email / Zalo (FR-G01), and FR-K02 deletion.

-- ---------------------------------------------------------------------------------------------
-- BR-11: per student × released task of the week, up to a local date. The service computes the rules
-- in TypeScript (domain/alerts.ts) so there is one implementation of BR-11.
-- ---------------------------------------------------------------------------------------------
create or replace function public.job_alert_candidates(p_tenant uuid, p_week_start date, p_local_date date)
returns table (student_id uuid, class_id uuid, task_date date, due_at timestamptz, status public.submission_status)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.student_id, c.class_id, t.task_date, t.due_at, coalesce(s.status, 'not_started'::public.submission_status)
    from public.challenges c
    join public.classes cl on cl.id = c.class_id and cl.archived_at is null
    join public.tasks t on t.challenge_id = c.id and t.released_at is not null
    join public.enrollments e on e.class_id = c.class_id and e.status = 'active'
         and e.joined_on <= t.task_date and (e.left_on is null or e.left_on > t.task_date)
    left join public.submissions s on s.task_id = t.id and s.student_id = e.student_id
   where c.tenant_id = p_tenant and c.week_start = p_week_start and c.status <> 'draft' and t.task_date <= p_local_date;
$$;

-- BR-11 cap: the unique (student, kind, week) constraint makes this idempotent. Returns true when created.
create or replace function public.job_record_alert(p_tenant uuid, p_student uuid, p_class uuid, p_kind public.alert_kind,
                                                   p_week_start date, p_detail jsonb)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  insert into public.teacher_alerts (tenant_id, student_id, class_id, kind, week_start, detail)
  values (p_tenant, p_student, p_class, p_kind, p_week_start, coalesce(p_detail, '{}'::jsonb))
  on conflict (student_id, kind, week_start) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

-- Staff members of a tenant holding a permission (optionally limited to those whose class scope covers p_class).
create or replace function app.staff_with_perm(p_tenant uuid, p_perm text, p_class uuid default null)
returns table (user_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct m.user_id
    from public.memberships m
    join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
   where m.tenant_id = p_tenant and m.status = 'active'
     and (p_class is null or not m.class_scoped
          or exists (select 1 from public.membership_class_scopes cs where cs.membership_id = m.id and cs.class_id = p_class));
$$;

-- FR-G04: one 07:00 digest per staff member bundling the undigested alerts they may see; alerts are then marked digested.
-- Names are fine for staff; no scores (FR-G02).
create or replace function public.job_teacher_digest(p_tenant uuid, p_local_date date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  insert into public.notifications (tenant_id, recipient_user, channel, kind, local_date, payload, dedupe_key, scheduled_for)
  select p_tenant, u.user_id, 'web_push', 'teacher_digest', p_local_date,
         jsonb_build_object('count', count(*), 'items',
           jsonb_agg(jsonb_build_object('student', s.full_name, 'class', cl.name, 'kind', a.kind) order by cl.name, s.full_name)),
         'teacher_digest:' || u.user_id || ':' || p_local_date, now()
    from public.teacher_alerts a
    join public.students s on s.id = a.student_id
    join public.classes cl on cl.id = a.class_id
    cross join lateral (select w.user_id from app.staff_with_perm(p_tenant, 'alert.read', a.class_id) w) u
   where a.tenant_id = p_tenant and a.digested_at is null
   group by u.user_id
  on conflict (dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  update public.teacher_alerts set digested_at = now() where tenant_id = p_tenant and digested_at is null;
  return v_rows;
end $$;

-- BR-10 review_first: Sunday 18:00 reminder to reviewers when reports are still unreviewed.
create or replace function public.job_review_reminder(p_tenant uuid, p_week_start date, p_local_date date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pending int; v_rows int;
begin
  select count(*) into v_pending from public.weekly_reports
   where tenant_id = p_tenant and week_start = p_week_start and status = 'draft';
  if v_pending = 0 then return 0; end if;
  insert into public.notifications (tenant_id, recipient_user, channel, kind, local_date, payload, dedupe_key, scheduled_for)
  select p_tenant, w.user_id, 'web_push', 'report_review', p_local_date,
         jsonb_build_object('count', v_pending, 'week_start', p_week_start),
         'report_review:' || w.user_id || ':' || p_week_start, now()
    from app.staff_with_perm(p_tenant, 'report.review') w
  on conflict (dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------------------------
-- FR-F04: notify the student when graded. Grades of one day are batched into one notification
-- (dedupe per student × local day). If today's notice already went out, the grade waits for tomorrow's
-- batch at the morning reminder time. Never contains the score (FR-G02). Not counted in BR-08's cap.
-- ---------------------------------------------------------------------------------------------
create or replace function app.grades_notify() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_student uuid; v_user uuid; v_title text; v_tz text; v_local date; v_settings jsonb; v_rows int;
begin
  select s.student_id, st.user_id, t.title into v_student, v_user, v_title
    from public.submissions s join public.students st on st.id = s.student_id join public.tasks t on t.id = s.task_id
   where s.id = new.submission_id;
  select settings into v_settings from public.tenants where id = new.tenant_id;
  v_tz := coalesce(v_settings ->> 'timezone', 'Asia/Ho_Chi_Minh');
  v_local := (now() at time zone v_tz)::date;

  for i in 0..1 loop
    insert into public.notifications (tenant_id, recipient_user, student_id, channel, kind, local_date, payload, dedupe_key, scheduled_for)
    values (new.tenant_id, v_user, v_student, 'web_push', 'graded', v_local + i,
            jsonb_build_object('count', 1, 'titles', jsonb_build_array(v_title)),
            'graded:' || v_student || ':' || (v_local + i),
            case when i = 0 then now() + interval '15 minutes' -- let a grading session finish before sending
                 else ((v_local + 1)::timestamp + coalesce(v_settings #>> '{reminderTimes,morning}', '07:00')::time) at time zone v_tz end)
    on conflict (dedupe_key) do update
      set payload = jsonb_build_object('count', (public.notifications.payload ->> 'count')::int + 1,
                                       'titles', (public.notifications.payload -> 'titles') || to_jsonb(v_title))
      where public.notifications.status = 'pending';
    get diagnostics v_rows = row_count;
    exit when v_rows > 0;
  end loop;
  return new;
end $$;
create trigger grades_notify after insert on public.grades for each row execute function app.grades_notify();

-- ---------------------------------------------------------------------------------------------
-- Notification dispatch (service role). Reminder rows are counters for BR-08 and are delivered through
-- the Zalo outbox, so they are never claimed here. A student's Zalo chat is returned only when it is a
-- private chat linked to that student (BR-06: personal notices never go to a group).
-- ---------------------------------------------------------------------------------------------
alter table public.notifications
  add column attempts int not null default 0,
  add column locked_until timestamptz,
  add column last_error text;
create index notifications_due on public.notifications (scheduled_for) where status = 'pending';

create or replace function public.notif_claim(p_limit int default 50, p_lease_seconds int default 120)
returns table (id uuid, tenant_id uuid, recipient_user uuid, student_id uuid, kind text, payload jsonb, attempts int,
               settings jsonb, email text, push jsonb, zalo_chat text)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
  with due as (
    select n.id from public.notifications n
     where n.status = 'pending' and n.scheduled_for <= now()
       and n.kind not in ('reminder_morning', 'reminder_evening')
       and (n.locked_until is null or n.locked_until < now())
     order by n.scheduled_for
     limit p_limit
     for update skip locked
  ), leased as (
    update public.notifications n set locked_until = now() + make_interval(secs => p_lease_seconds)
      from due where n.id = due.id
    returning n.*
  )
  select l.id, l.tenant_id, l.recipient_user, l.student_id, l.kind, l.payload, l.attempts, t.settings,
         coalesce(u.email, st.email),
         coalesce((select jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'keys', p.keys))
                     from public.push_subscriptions p where p.user_id = l.recipient_user), '[]'::jsonb),
         (select ch.chat_id from public.zalo_chats ch
           where ch.student_id = l.student_id and ch.target_kind = 'student' and ch.chat_kind = 'private' and ch.unlinked_at is null
           order by ch.linked_at desc limit 1)
    from leased l
    join public.tenants t on t.id = l.tenant_id
    left join auth.users u on u.id = l.recipient_user
    left join public.students st on st.id = l.student_id;
end $$;

-- outcome: sent | retry | deferred | failed. Retry counts an attempt; deferred (quiet hours) does not.
create or replace function public.notif_result(p_id uuid, p_outcome text, p_channel public.channel default null,
                                               p_next_at timestamptz default null, p_error text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_outcome = 'sent' then
    update public.notifications set status = 'sent', sent_at = now(), channel = coalesce(p_channel, channel),
           attempts = attempts + 1, locked_until = null, last_error = null where id = p_id;
  elsif p_outcome = 'retry' then
    update public.notifications set attempts = attempts + 1, scheduled_for = p_next_at, locked_until = null,
           last_error = left(p_error, 500) where id = p_id;
  elsif p_outcome = 'deferred' then
    update public.notifications set scheduled_for = p_next_at, locked_until = null where id = p_id;
  elsif p_outcome = 'failed' then
    update public.notifications set status = 'failed', attempts = attempts + 1, locked_until = null,
           last_error = left(p_error, 500) where id = p_id;
  else
    raise exception 'unknown outcome %', p_outcome using errcode = '22023';
  end if;
end $$;

-- A web push endpoint that the push service reports gone (404/410) is removed.
create or replace function public.push_subscription_gone(p_endpoint text) returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.push_subscriptions where endpoint = p_endpoint;
$$;

-- ---------------------------------------------------------------------------------------------
-- FR-K02 / SEC-06: delete a student on request, including files (removed by the API from Storage first)
-- and personal data inside the audit trail. Backups age out after the 30-day retention (NFR-R04); the
-- deletion log records when that will be complete, without holding any personal data itself.
-- ---------------------------------------------------------------------------------------------
create table public.deletion_log (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants (id) on delete cascade,
  subject           text not null check (subject in ('student')),
  subject_id        uuid not null,
  requested_by      uuid references auth.users (id) on delete set null,
  files_deleted     int not null default 0,
  deleted_at        timestamptz not null default now(),
  backups_expire_at timestamptz not null default now() + interval '30 days'
);
alter table public.deletion_log enable row level security;
create policy deletion_log_read on public.deletion_log for select to authenticated using (app.has_perm(tenant_id, 'data.delete'));
create trigger deletion_log_append_only before update or delete on public.deletion_log
  for each row execute function app.forbid_mutation();

-- The audit log stays append-only, except for redaction during a lawful deletion (flag set locally below).
create or replace function app.forbid_mutation() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'audit_log' and current_setting('app.allow_redaction', true) = 'on' and current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;

-- BR-12 keeps sent reports immutable, but a lawful erasure (FR-K02) must be able to remove them.
create or replace function app.weekly_reports_immutable() returns trigger language plpgsql as $$
begin
  if old.status = 'sent' and not (tg_op = 'DELETE' and current_setting('app.allow_redaction', true) = 'on' and current_user not in ('authenticated', 'anon')) then
    raise exception 'sent weekly reports are immutable (BR-12)' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

create or replace function public.delete_student_data(p_student uuid, p_actor uuid, p_files_deleted int)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_user uuid; v_guardians uuid[]; v_log uuid;
begin
  select tenant_id, user_id into v_tenant, v_user from public.students where id = p_student;
  if v_tenant is null then return null; end if;
  select coalesce(array_agg(guardian_id), '{}') into v_guardians from public.guardian_links where student_id = p_student;

  perform set_config('app.allow_redaction', 'on', true);
  delete from public.students where id = p_student; -- cascades: enrollments, submissions (+versions, grades), assessments,
                                                    -- reports, snapshots, notes, alerts, guardian links, Zalo chats, notifications
  -- Guardians who were only linked to this student hold personal data with no remaining purpose.
  delete from public.guardians g where g.id = any(v_guardians)
     and not exists (select 1 from public.guardian_links gl where gl.guardian_id = g.id);
  -- The student's membership in this tenant (their login may still belong to other tenants).
  if v_user is not null then
    delete from public.memberships m using public.roles r
     where m.user_id = v_user and m.tenant_id = v_tenant and r.id = m.role_id and r.key = 'student';
  end if;

  update public.audit_log set before = case when before is null then null else jsonb_build_object('redacted', true) end,
                              after  = case when after  is null then null else jsonb_build_object('redacted', true) end
   where tenant_id = v_tenant
     and (entity_id = p_student or before ->> 'student_id' = p_student::text or after ->> 'student_id' = p_student::text
          or entity_id = any(v_guardians));
  perform set_config('app.allow_redaction', 'off', true);

  insert into public.deletion_log (tenant_id, subject, subject_id, requested_by, files_deleted)
  values (v_tenant, 'student', p_student, p_actor, p_files_deleted) returning id into v_log;
  return v_log;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: every function here is for the service role (scheduler / API) only.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.job_alert_candidates(uuid, date, date), public.job_record_alert(uuid, uuid, uuid, public.alert_kind, date, jsonb),
  public.job_teacher_digest(uuid, date), public.job_review_reminder(uuid, date, date), public.notif_claim(int, int),
  public.notif_result(uuid, text, public.channel, timestamptz, text), public.push_subscription_gone(text),
  public.delete_student_data(uuid, uuid, int), app.staff_with_perm(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.job_alert_candidates(uuid, date, date), public.job_record_alert(uuid, uuid, uuid, public.alert_kind, date, jsonb),
  public.job_teacher_digest(uuid, date), public.job_review_reminder(uuid, date, date), public.notif_claim(int, int),
  public.notif_result(uuid, text, public.channel, timestamptz, text), public.push_subscription_gone(text),
  public.delete_student_data(uuid, uuid, int)
  to service_role;
