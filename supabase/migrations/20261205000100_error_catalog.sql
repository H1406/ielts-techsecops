-- =============================================================================================
-- Audit item 4: one error contract from the database to the client.
--
-- PROBLEM
--   * RAISE sites used free-text English messages ("due_at cannot be after the weekly cutoff (BR-05)"),
--     some without an explicit SQLSTATE, so neither the API nor the web app could tell errors apart
--     without string matching, and logs only said "internal".
--   * CHECK constraints had generated names (tasks_check, classes_check1, zalo_chats_check3): a log line
--     "violates check constraint tasks_check" says nothing about which rule broke.
--
-- WHAT THIS MIGRATION DOES
--   1. public.error_catalog: every business error the database can raise, with a stable dotted code,
--      its SQLSTATE and the HTTP status the API must return. Mirrored by
--      supabase/functions/_shared/domain/errors.ts (errors.test.ts fails if the two drift).
--   2. app.raise_error(code, detail): the only way new SQL raises a business error. It raises with
--      MESSAGE = the code (machine-readable), DETAIL = JSON context, HINT = human description.
--      SQLSTATEs keep their existing classes (42501, 22023, 23514, …) so callers that catch
--      insufficient_privilege / check_violation keep working.
--   3. Rewrites existing RAISE sites (tasks_validate, guardian_links_limit, report immutability,
--      append-only logs, create_tenant, my_submission, submit_work, self_mark) to use catalog codes.
--      Logic is unchanged; only the error raised differs.
--   4. Renames generated CHECK constraint names to names that describe the rule.
-- =============================================================================================

create table public.error_catalog (
  code        text primary key check (code ~ '^[a-z_]+\.[a-z_]+$'),
  sqlstate    char(5) not null,
  http_status int not null check (http_status between 400 and 599),
  description text not null
);
alter table public.error_catalog enable row level security;
create policy error_catalog_read on public.error_catalog for select to authenticated using (true);

-- Keep in sync with domain/errors.ts ERROR_CATALOG (errors.test.ts parses this block).
insert into public.error_catalog (code, sqlstate, http_status, description) values
  ('auth.not_authenticated',               '28000', 401, 'Sign in first'),
  ('permission.denied',                    '42501', 403, 'You do not have permission for this action'),
  ('tenant.already_owner',                 '23505', 409, 'This user already owns a tenant'),
  ('tenant.inactive',                      '42501', 403, 'The tenant is suspended or closed'),
  ('tenant.status_managed',                '42501', 403, 'Tenant status is managed by the system and operators only'),
  ('settings.invalid',                     '23514', 422, 'Tenant settings break a hard limit or have a wrong format'),
  ('membership.role_foreign_tenant',       '23514', 422, 'A membership can only use a system role or a role of its own tenant'),
  ('invitation.class_foreign_tenant',      '23514', 422, 'An invitation can only scope classes of its own tenant'),
  ('task.not_available',                   '42501', 403, 'The task is not released or not assigned to you'),
  ('task.date_outside_week',               '23514', 422, 'A task must fall Monday to Saturday of its challenge week (BR-01)'),
  ('task.due_after_cutoff',                '23514', 422, 'A due time cannot be after the weekly cutoff (BR-05)'),
  ('task.due_before_day',                  '23514', 422, 'A due time cannot be before the task day'),
  ('submission.graded_closed',             '42501', 409, 'Already graded: resubmission is closed (FR-D05)'),
  ('submission.excused',                   '42501', 409, 'The task was excused'),
  ('submission.evidence_rule',             '22023', 422, 'The evidence does not meet the task rule (BR-04)'),
  ('submission.self_mark_not_allowed',     '42501', 422, 'Self-marking is only allowed on self-study and vocabulary tasks (BR-04)'),
  ('submission.invalid_transition',        '23514', 409, 'This status change is not allowed (BR-02)'),
  ('submission.client_update_forbidden',   '42501', 403, 'Staff may only excuse or un-excuse a submission directly'),
  ('grade.not_gradable',                   '23514', 422, 'Only submitted Writing/Speaking work can be graded (FR-F02)'),
  ('grade.criteria_invalid',               '23514', 422, 'Grades need all 4 IELTS criteria as bands and the matching overall, or neither (FR-F02)'),
  ('guardian.limit_reached',               '23514', 422, 'A student can have at most 2 active guardians'),
  ('report.immutable',                     '42501', 409, 'A sent weekly report cannot change (BR-12)'),
  ('report.consent_required',              '23514', 422, 'No consent on record for this guardian, or an adult student did not opt in (BR-09, SEC-03)'),
  ('log.append_only',                      '42501', 403, 'Audit and deletion logs are append-only (FR-K03)'),
  ('file.path_outside_folder',             '42501', 403, 'A file path must sit inside the submission''s own folder'),
  ('homework.class_ids_required',          '22023', 422, 'Pick at least one class'),
  ('homework.media_outside_tenant',        '42501', 403, 'A prompt image must be inside the tenant folder'),
  ('homework.not_available',               '42501', 403, 'The homework is not released or not assigned to you'),
  ('homework.no_questions',                '22023', 409, 'This homework has no questions yet'),
  ('homework.attempts_exhausted',          'P0001', 409, 'No attempts left'),
  ('homework.closed',                      '42501', 409, 'This homework is graded or excused');

create or replace function app.raise_error(p_code text, p_detail jsonb default null) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.error_catalog;
begin
  select * into v from public.error_catalog where code = p_code;
  if not found then
    raise exception using errcode = 'XX000', message = 'unknown error code', detail = p_code;
  end if;
  raise exception using errcode = v.sqlstate, message = v.code,
                        detail = coalesce(p_detail::text, '{}'), hint = v.description;
end $$;
revoke all on function app.raise_error(text, jsonb) from public, anon;
grant execute on function app.raise_error(text, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Existing RAISE sites → catalog codes (same logic as before).
-- ---------------------------------------------------------------------------------------------
create or replace function app.tasks_validate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_week date; v_tz text;
begin
  select week_start into v_week from public.challenges where id = new.challenge_id;
  if new.task_date < v_week or new.task_date > v_week + 5 then
    perform app.raise_error('task.date_outside_week', jsonb_build_object('task_date', new.task_date, 'week_start', v_week));
  end if;
  v_tz := app.tenant_tz(new.tenant_id);
  if new.due_at > app.week_cutoff(new.tenant_id, v_week) then
    perform app.raise_error('task.due_after_cutoff', jsonb_build_object('due_at', new.due_at, 'cutoff', app.week_cutoff(new.tenant_id, v_week)));
  end if;
  if new.due_at < (new.task_date::timestamp at time zone v_tz) then
    perform app.raise_error('task.due_before_day', jsonb_build_object('due_at', new.due_at, 'task_date', new.task_date));
  end if;
  return new;
end $$;

create or replace function app.guardian_links_limit() returns trigger language plpgsql as $$
begin
  if new.revoked_at is null and (
    select count(*) from public.guardian_links
    where student_id = new.student_id and revoked_at is null and id <> new.id
  ) >= 2 then
    perform app.raise_error('guardian.limit_reached', jsonb_build_object('student_id', new.student_id));
  end if;
  return new;
end $$;

create or replace function app.weekly_reports_immutable() returns trigger language plpgsql as $$
begin
  if old.status = 'sent' and not (tg_op = 'DELETE' and current_setting('app.allow_redaction', true) = 'on' and current_user not in ('authenticated', 'anon')) then
    perform app.raise_error('report.immutable', jsonb_build_object('report_id', old.id));
  end if;
  return coalesce(new, old);
end $$;

create or replace function app.forbid_mutation() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'audit_log' and current_setting('app.allow_redaction', true) = 'on' and current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  perform app.raise_error('log.append_only', jsonb_build_object('table', tg_table_name));
  return null;
end $$;

create or replace function public.create_tenant(p_name text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_owner_role uuid;
begin
  if auth.uid() is null then perform app.raise_error('auth.not_authenticated'); end if;
  if exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.user_id = auth.uid() and r.key = 'owner' and m.status = 'active'
  ) then
    perform app.raise_error('tenant.already_owner');
  end if;
  insert into public.tenants (name) values (p_name) returning id into v_tenant;
  select id into v_owner_role from public.roles where key = 'owner' and tenant_id is null;
  insert into public.memberships (tenant_id, user_id, role_id) values (v_tenant, auth.uid(), v_owner_role);
  return v_tenant;
end $$;

create or replace function app.my_submission(p_task uuid) returns public.submissions
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub public.submissions;
begin
  select s.* into v_sub from public.submissions s
   where s.task_id = p_task and s.student_id in (select app.my_student_ids());
  if not found then
    perform app.ensure_submissions(p_task);
    select s.* into v_sub from public.submissions s
     where s.task_id = p_task and s.student_id in (select app.my_student_ids());
  end if;
  if not found or not exists (select 1 from public.tasks t where t.id = p_task and t.released_at is not null and t.released_at <= now()) then
    perform app.raise_error('task.not_available', jsonb_build_object('task_id', p_task));
  end if;
  return v_sub;
end $$;

create or replace function public.submit_work(
  p_task uuid, p_body text default null, p_file_paths text[] default '{}', p_audio_seconds int default null
) returns public.submission_status
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sub   public.submissions;
  v_task  public.tasks;
  v_week  date;
  v_words int := coalesce(array_length(regexp_split_to_array(nullif(trim(coalesce(p_body, '')), ''), '\s+'), 1), 0);
  v_min_audio int;
  v_ok    boolean;
  v_status public.submission_status;
  v_now   timestamptz := now();
begin
  v_sub := app.my_submission(p_task);
  select * into v_task from public.tasks where id = p_task;
  select week_start into v_week from public.challenges where id = v_task.challenge_id;

  if v_sub.status = 'graded' then perform app.raise_error('submission.graded_closed', jsonb_build_object('task_id', p_task)); end if;
  if v_sub.status = 'excused' then perform app.raise_error('submission.excused', jsonb_build_object('task_id', p_task)); end if;

  v_min_audio := coalesce(v_task.min_audio_seconds,
                          (select (settings ->> 'minAudioSeconds')::int from public.tenants where id = v_task.tenant_id), 30);
  v_ok := case v_task.evidence_type
    when 'text_or_photo' then (v_words > 0 and v_words >= coalesce(v_task.min_words, 0))
                              or (coalesce(array_length(p_file_paths, 1), 0) between 1 and 5)
    when 'audio'         then coalesce(array_length(p_file_paths, 1), 0) >= 1 and coalesce(p_audio_seconds, 0) >= v_min_audio
    when 'auto_graded'   then false
    when 'self_mark'     then true
  end;
  if not v_ok then
    perform app.raise_error('submission.evidence_rule', jsonb_build_object(
      'evidence_type', v_task.evidence_type, 'words', v_words, 'min_words', v_task.min_words,
      'files', coalesce(array_length(p_file_paths, 1), 0), 'audio_seconds', p_audio_seconds, 'min_audio_seconds', v_min_audio));
  end if;

  insert into public.submission_versions (tenant_id, submission_id, body_text, word_count, file_paths, audio_seconds)
  values (v_sub.tenant_id, v_sub.id, p_body, v_words, p_file_paths, p_audio_seconds);

  v_status := app.classify_submission(v_sub.status, v_task.evidence_type, v_now, v_task.due_at,
                                      app.week_cutoff(v_task.tenant_id, v_week));
  update public.submissions
     set status = v_status,
         evidence_at = coalesce(evidence_at, case when v_status <> 'missed' then v_now end)
   where id = v_sub.id;
  return v_status;
end $$;

create or replace function public.self_mark(p_task uuid, p_note text default null) returns public.submission_status
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub public.submissions; v_task public.tasks; v_status public.submission_status;
begin
  select * into v_task from public.tasks where id = p_task;
  if v_task.evidence_type is distinct from 'self_mark' then
    perform app.raise_error('submission.self_mark_not_allowed', jsonb_build_object('task_id', p_task, 'evidence_type', v_task.evidence_type));
  end if;
  v_sub := app.my_submission(p_task);
  v_status := app.classify_submission(v_sub.status, 'self_mark', now(), v_task.due_at,
    app.week_cutoff(v_task.tenant_id, (select week_start from public.challenges where id = v_task.challenge_id)));
  update public.submissions
     set status = v_status,
         evidence_at = coalesce(evidence_at, case when v_status = 'self_marked' then now() end),
         self_mark_note = coalesce(p_note, self_mark_note)
   where id = v_sub.id;
  return v_status;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Constraint names that say which rule broke (they appear verbatim in PostgREST errors and logs).
-- ---------------------------------------------------------------------------------------------
alter table public.classes          rename constraint classes_check            to classes_band_min_le_max;
alter table public.classes          rename constraint classes_check1           to classes_starts_le_ends;
alter table public.enrollments      rename constraint enrollments_check        to enrollments_left_after_joined;
alter table public.invitations      rename constraint invitations_check        to invitations_student_needs_student_id;
alter table public.invitations      rename constraint invitations_check1       to invitations_guardian_needs_link;
alter table public.tasks            rename constraint tasks_check              to tasks_evidence_matches_skill;
alter table public.tasks            rename constraint tasks_task_date_check    to tasks_day_mon_to_sat;
alter table public.task_questions   rename constraint task_questions_check     to task_questions_choice_needs_options;
alter table public.zalo_link_codes  rename constraint zalo_link_codes_check    to zalo_link_codes_guardian_target;
alter table public.zalo_link_codes  rename constraint zalo_link_codes_check1   to zalo_link_codes_student_target;
alter table public.zalo_link_codes  rename constraint zalo_link_codes_check2   to zalo_link_codes_class_target;
alter table public.zalo_chats       rename constraint zalo_chats_check         to zalo_chats_guardian_target;
alter table public.zalo_chats       rename constraint zalo_chats_check1        to zalo_chats_student_target;
alter table public.zalo_chats       rename constraint zalo_chats_check2        to zalo_chats_class_target;
alter table public.zalo_chats       rename constraint zalo_chats_check3        to zalo_chats_class_is_group;
alter table public.zalo_outbox      rename constraint zalo_outbox_check        to zalo_outbox_token_needs_guardian;
