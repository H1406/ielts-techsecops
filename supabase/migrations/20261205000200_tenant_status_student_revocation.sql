-- =============================================================================================
-- Audit item 1: revoking access must work for every role, and a teacher leaving must take the
-- tenant's students with them.
--
-- PROBLEM (reproduced on 2026-12-05)
--   * app.my_student_ids() only matched students.user_id = auth.uid(). A student whose membership was
--     set to 'removed' or 'suspended' could still read their student row, classes, enrolments, tasks,
--     submissions, grades and reports, and still submit work through the RPCs. The service-role homework
--     RPCs (hw_student_context / hw_record_attempt / hw_mark_started) had the same gap.
--   * tenants had no status. Removing the teacher (the only owner of an R1 tenant) left every student
--     and assistant of that tenant with full access, and jobs kept sending reminders and reports.
--
-- WHAT THIS MIGRATION DOES
--   1. tenants.status ('active' | 'suspended' | 'closed') + reason + timestamp.
--      Clients can never change it (trigger, error tenant.status_managed); operators use the service role.
--   2. Automatic cascade: when the last active owner of a tenant is suspended/removed/deleted, the
--      tenant becomes 'suspended' (reason 'no_active_owner'); when an owner becomes active again, a tenant
--      suspended for that reason is re-activated. 'closed' is only set by an operator and never undone here.
--   3. Every permission helper now requires the tenant to be active AND the caller's own membership to be
--      active: has_perm, is_member, can_class, can_student, my_student_ids (via app.student_ids_of).
--      Because RLS and all RPCs go through these helpers, a revoke takes effect on the next query
--      (no JWT expiry wait).
--   4. Homework RPCs identify the student through app.student_ids_of(p_user) instead of students.user_id.
--   5. Suspending a tenant cancels its queued Zalo messages and pending notifications; job_tenants()
--      returns only active tenants for the scheduler.
-- =============================================================================================

create type public.tenant_status as enum ('active', 'suspended', 'closed');

alter table public.tenants
  add column status        public.tenant_status not null default 'active',
  add column status_reason text,
  add column status_at     timestamptz;

create or replace function app.tenant_active(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenants where id = p_tenant and status = 'active');
$$;

-- Only the system (triggers running as the table owner) and operators (service role) set tenant status.
create or replace function app.tenants_guard_status() returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status and current_user in ('authenticated', 'anon') then
    perform app.raise_error('tenant.status_managed', jsonb_build_object('tenant_id', old.id));
  end if;
  if new.status is distinct from old.status then
    new.status_at := now();
  end if;
  return new;
end $$;
create trigger tenants_guard_status before update on public.tenants
  for each row execute function app.tenants_guard_status();

-- ---------------------------------------------------------------------------------------------
-- Permission helpers: tenant active + own membership active.
-- ---------------------------------------------------------------------------------------------
create or replace function app.has_perm(p_tenant uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.memberships m
      join public.tenants t on t.id = m.tenant_id and t.status = 'active'
      join public.role_permissions rp on rp.role_id = m.role_id
     where m.user_id = auth.uid() and m.tenant_id = p_tenant and m.status = 'active' and rp.permission_key = p_perm
  );
$$;

create or replace function app.is_member(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.memberships m join public.tenants t on t.id = m.tenant_id and t.status = 'active'
     where m.user_id = auth.uid() and m.tenant_id = p_tenant and m.status = 'active'
  );
$$;

create or replace function app.can_class(p_class uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.classes c
      join public.tenants t on t.id = c.tenant_id and t.status = 'active'
      join public.memberships m on m.tenant_id = c.tenant_id and m.user_id = auth.uid() and m.status = 'active'
      join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
     where c.id = p_class
       and (not m.class_scoped or exists (
         select 1 from public.membership_class_scopes s where s.membership_id = m.id and s.class_id = c.id))
  );
$$;

create or replace function app.can_student(p_student uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.students s
      join public.tenants t on t.id = s.tenant_id and t.status = 'active'
      join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = auth.uid() and m.status = 'active'
      join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
     where s.id = p_student
       and (not m.class_scoped or exists (
         select 1 from public.enrollments e
           join public.membership_class_scopes sc on sc.class_id = e.class_id and sc.membership_id = m.id
          where e.student_id = s.id))
  );
$$;

-- Student records a user may act as: linked login + an ACTIVE student membership + an ACTIVE tenant.
create or replace function app.student_ids_of(p_user uuid) returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id
    from public.students s
    join public.tenants t on t.id = s.tenant_id and t.status = 'active'
    join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = s.user_id and m.status = 'active'
    join public.roles r on r.id = m.role_id and r.key = 'student'
   where s.user_id = p_user;
$$;

create or replace function app.my_student_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select app.student_ids_of(auth.uid());
$$;

revoke all on function app.tenant_active(uuid), app.student_ids_of(uuid) from public, anon;
grant execute on function app.tenant_active(uuid) to authenticated, service_role;
grant execute on function app.student_ids_of(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Owner removal ⇒ tenant suspended (and back). Runs as the table owner, so it may set the status.
-- ---------------------------------------------------------------------------------------------
create or replace function app.tenant_owner_watch() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid := coalesce(new.tenant_id, old.tenant_id);
  v_has_owner boolean;
begin
  if not exists (select 1 from public.roles r where r.id = coalesce(new.role_id, old.role_id) and r.key = 'owner') then
    return null;
  end if;
  select exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id and r.key = 'owner'
     where m.tenant_id = v_tenant and m.status = 'active'
  ) into v_has_owner;

  if not v_has_owner then
    update public.tenants set status = 'suspended', status_reason = 'no_active_owner'
     where id = v_tenant and status = 'active';
  else
    update public.tenants set status = 'active', status_reason = null
     where id = v_tenant and status = 'suspended' and status_reason = 'no_active_owner';
  end if;
  return null;
end $$;
create trigger memberships_owner_watch after insert or update of status, role_id or delete on public.memberships
  for each row execute function app.tenant_owner_watch();

-- Suspension stops outbound traffic: queued Zalo messages are cancelled, pending notices fail.
create or replace function app.tenant_suspended_stop_outbound() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status <> 'active' and old.status = 'active' then
    update public.zalo_outbox set status = 'cancelled', locked_until = null, last_error = 'tenant_' || new.status
     where tenant_id = new.id and status in ('pending', 'sending');
    update public.notifications set status = 'failed', locked_until = null, last_error = 'tenant_' || new.status
     where tenant_id = new.id and status = 'pending';
  end if;
  return null;
end $$;
create trigger tenants_suspended_stop_outbound after update of status on public.tenants
  for each row execute function app.tenant_suspended_stop_outbound();

-- Scheduler: only active tenants get jobs (replaces selecting every tenant).
create or replace function public.job_tenants() returns table (id uuid, settings jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.settings from public.tenants t where t.status = 'active' order by t.created_at;
$$;
revoke all on function public.job_tenants() from public, anon, authenticated;
grant execute on function public.job_tenants() to service_role;

-- my_contexts: a suspended tenant no longer appears in the app's tenant list.
create or replace function public.my_contexts()
returns table (tenant_id uuid, tenant_name text, role_key text, permissions text[], settings jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.name, r.key,
         array(select rp.permission_key from public.role_permissions rp where rp.role_id = r.id order by 1),
         t.settings
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id and t.status = 'active'
    join public.roles r on r.id = m.role_id
   where m.user_id = auth.uid() and m.status = 'active'
   order by t.created_at;
$$;

-- ---------------------------------------------------------------------------------------------
-- Homework RPCs (service role): the student is resolved with app.student_ids_of(p_user).
-- Bodies are otherwise unchanged from 20261204001100_web_homework.sql, with catalog error codes.
-- ---------------------------------------------------------------------------------------------
create or replace function public.hw_student_context(p_task uuid, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t public.tasks; v_week date; v_student uuid; v_sub public.submissions;
begin
  select * into v_t from public.tasks where id = p_task and released_at is not null and released_at <= now();
  if not found then return null; end if;
  select c.week_start into v_week from public.challenges c where c.id = v_t.challenge_id;
  select s.id into v_student
    from public.students s
    join public.enrollments e on e.student_id = s.id and e.class_id = app.task_class(p_task)
   where s.id in (select app.student_ids_of(p_user)) and s.tenant_id = v_t.tenant_id
   limit 1;
  if v_student is null then return null; end if;
  perform app.ensure_submissions(p_task);
  select * into v_sub from public.submissions where task_id = p_task and student_id = v_student;
  if not found then return null; end if;

  return jsonb_build_object(
    'tenantId', v_t.tenant_id, 'studentId', v_student, 'submissionId', v_sub.id, 'status', v_sub.status,
    'task', jsonb_build_object('id', v_t.id, 'title', v_t.title, 'prompt', v_t.prompt, 'skill', v_t.skill,
      'evidenceType', v_t.evidence_type, 'taskDate', v_t.task_date, 'dueAt', v_t.due_at, 'estMinutes', v_t.est_minutes,
      'maxAttempts', v_t.max_attempts, 'answerReveal', v_t.answer_reveal, 'weekStart', v_week,
      'cutoffAt', app.week_cutoff(v_t.tenant_id, v_week)),
    'questions', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'kind', q.kind, 'prompt', q.prompt, 'options', q.options,
        'answer', q.answer, 'wordLimit', q.word_limit, 'explanation', q.explanation, 'points', q.points) order by q.position)
      from public.task_questions q where q.task_id = p_task), '[]'),
    'attempts', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'createdAt', v.created_at, 'answers', v.answers,
        'score', v.score, 'maxScore', v.max_score) order by v.created_at)
      from public.submission_versions v where v.submission_id = v_sub.id and v.answers is not null and not v.is_draft), '[]'));
end $$;

create or replace function public.hw_record_attempt(p_task uuid, p_user uuid, p_answers jsonb, p_score int, p_max_score int)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t public.tasks; v_week date; v_sub public.submissions; v_used int; v_status public.submission_status; v_now timestamptz := now();
begin
  select * into v_t from public.tasks where id = p_task and released_at is not null and released_at <= v_now;
  if not found or v_t.evidence_type <> 'auto_graded' then
    perform app.raise_error('homework.not_available', jsonb_build_object('task_id', p_task));
  end if;
  if not exists (select 1 from public.task_questions where task_id = p_task) then
    perform app.raise_error('homework.no_questions', jsonb_build_object('task_id', p_task));
  end if;
  select s.* into v_sub from public.submissions s
   where s.task_id = p_task and s.student_id in (select app.student_ids_of(p_user)) for update of s;
  if not found then perform app.raise_error('homework.not_available', jsonb_build_object('task_id', p_task)); end if;
  if v_sub.status in ('graded', 'excused') then
    perform app.raise_error('homework.closed', jsonb_build_object('task_id', p_task, 'status', v_sub.status));
  end if;

  select count(*) into v_used from public.submission_versions where submission_id = v_sub.id and answers is not null and not is_draft;
  if v_t.max_attempts is not null and v_used >= v_t.max_attempts then
    perform app.raise_error('homework.attempts_exhausted', jsonb_build_object('task_id', p_task, 'max_attempts', v_t.max_attempts));
  end if;

  insert into public.submission_versions (tenant_id, submission_id, answers, score, max_score)
  values (v_sub.tenant_id, v_sub.id, coalesce(p_answers, '{}'), p_score, p_max_score);

  select week_start into v_week from public.challenges where id = v_t.challenge_id;
  v_status := app.classify_submission(v_sub.status, v_t.evidence_type, v_now, v_t.due_at, app.week_cutoff(v_t.tenant_id, v_week));
  update public.submissions
     set status = v_status, evidence_at = coalesce(evidence_at, case when v_status <> 'missed' then v_now end)
   where id = v_sub.id;
  return jsonb_build_object('status', v_status, 'attemptNo', v_used + 1, 'submittedAt', v_now);
end $$;

create or replace function public.hw_mark_started(p_task uuid, p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.submissions s set status = 'in_progress'
   where s.task_id = p_task and s.status = 'not_started' and s.student_id in (select app.student_ids_of(p_user));
$$;

-- Staff homework RPCs: same bodies, catalog codes for their errors.
create or replace function public.hw_create_homework(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_class uuid; v_tenant uuid; v_tz text; v_date date := (p ->> 'taskDate')::date; v_week date := app.week_start_of((p ->> 'taskDate')::date);
  v_ch public.challenges; v_task uuid; v_release boolean; v_out jsonb := '[]'::jsonb;
begin
  if jsonb_array_length(coalesce(p -> 'classIds', '[]')) = 0 then perform app.raise_error('homework.class_ids_required'); end if;
  for v_class in select app.safe_uuid(x) from jsonb_array_elements_text(p -> 'classIds') x loop
    if v_class is null or not app.can_class(v_class, 'challenge.write') then
      perform app.raise_error('permission.denied', jsonb_build_object('class_id', v_class));
    end if;
    select tenant_id into v_tenant from public.classes where id = v_class and archived_at is null;
    if v_tenant is null then perform app.raise_error('permission.denied', jsonb_build_object('class_id', v_class, 'reason', 'archived_or_missing')); end if;
    v_tz := app.tenant_tz(v_tenant);
    if not app.hw_media_ok(v_tenant, p -> 'promptMedia') then perform app.raise_error('homework.media_outside_tenant'); end if;

    select * into v_ch from public.challenges where class_id = v_class and week_start = v_week;
    if not found then
      insert into public.challenges (tenant_id, class_id, week_start, theme, status, release_mode, published_at, created_by)
      values (v_tenant, v_class, v_week, coalesce(nullif(trim(p ->> 'theme'), ''), 'Homework'), 'scheduled', 'daily', now(), auth.uid())
      returning * into v_ch;
    end if;

    v_release := v_ch.status <> 'draft'
                 and (coalesce((p ->> 'releaseNow')::boolean, false) or v_date <= (now() at time zone v_tz)::date);

    insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, prompt, prompt_media, evidence_type, est_minutes,
                              due_at, min_words, min_audio_seconds, max_attempts, answer_reveal, position, released_at)
    values (v_tenant, v_ch.id, v_date, (p ->> 'skill')::public.skill, trim(p ->> 'title'), coalesce(p ->> 'prompt', ''),
            coalesce(p -> 'promptMedia', '[]'), (p ->> 'evidenceType')::public.evidence_type, (p ->> 'estMinutes')::int,
            (v_date + (p ->> 'dueTime')::time) at time zone v_tz,
            (p ->> 'minWords')::int, (p ->> 'minAudioSeconds')::int, (p ->> 'maxAttempts')::int,
            coalesce(p ->> 'answerReveal', 'after_due'),
            coalesce((select max(position) + 1 from public.tasks where challenge_id = v_ch.id), 0),
            case when v_release then now() end)
    returning id into v_task;

    perform app.hw_replace_questions(v_task, p -> 'questions');
    if v_release then perform app.ensure_submissions(v_task); end if;
    v_out := v_out || jsonb_build_object('classId', v_class, 'taskId', v_task, 'released', v_release);
  end loop;
  return v_out;
end $$;

create or replace function public.hw_update_homework(p_task uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t public.tasks; v_tz text; v_before jsonb;
begin
  select * into v_t from public.tasks where id = p_task;
  if not found or not app.can_class(app.task_class(p_task), 'challenge.write') then
    perform app.raise_error('permission.denied', jsonb_build_object('task_id', p_task));
  end if;
  v_tz := app.tenant_tz(v_t.tenant_id);
  if not app.hw_media_ok(v_t.tenant_id, p -> 'promptMedia') then perform app.raise_error('homework.media_outside_tenant'); end if;
  update public.tasks set
    title = coalesce(nullif(trim(p ->> 'title'), ''), title),
    prompt = coalesce(p ->> 'prompt', prompt),
    prompt_media = coalesce(p -> 'promptMedia', prompt_media),
    est_minutes = coalesce((p ->> 'estMinutes')::int, est_minutes),
    due_at = case when p ? 'dueTime' then (task_date + (p ->> 'dueTime')::time) at time zone v_tz else due_at end,
    min_words = case when p ? 'minWords' then (p ->> 'minWords')::int else min_words end,
    max_attempts = case when p ? 'maxAttempts' then (p ->> 'maxAttempts')::int else max_attempts end,
    answer_reveal = coalesce(p ->> 'answerReveal', answer_reveal)
  where id = p_task;

  if p ? 'questions' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'prompt', prompt, 'answer', answer) order by position), '[]')
      into v_before from public.task_questions where task_id = p_task;
    perform app.hw_replace_questions(p_task, p -> 'questions');
    if v_t.released_at is not null and v_before is distinct from (
         select coalesce(jsonb_agg(jsonb_build_object('id', id, 'prompt', prompt, 'answer', answer) order by position), '[]')
           from public.task_questions where task_id = p_task) then
      insert into public.task_edits (tenant_id, task_id, editor_id, before, after)
      values (v_t.tenant_id, p_task, auth.uid(), jsonb_build_object('questions', jsonb_array_length(v_before)),
              jsonb_build_object('questions', (select count(*) from public.task_questions where task_id = p_task)));
    end if;
  end if;
end $$;
