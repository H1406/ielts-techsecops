-- =============================================================================================
-- Audit item 5: data rules that only the application checked, moved into the database.
-- (Postgres has no CREATE ASSERTION; cross-row / cross-table rules are BEFORE triggers that raise.)
--
-- PROBLEM → FIX
--   a. grades.criteria was free jsonb: any keys, any numbers, and an overall that need not match the
--      criteria (FR-F02). → trigger grades_criteria: either comment-only (criteria and overall both null)
--      or exactly the 4 criteria of the task's skill, each a valid band, with overall = IELTS rounding of
--      their mean (same rule as domain/bands.ts roundIelts).
--   b. Nothing in the database stopped a report delivery to a guardian without consent, after the link
--      was revoked, or to the guardian of an adult who did not opt in (BR-09, SEC-03, Law 91/2025).
--      → trigger report_deliveries_consent on insert and on retry, mirroring domain/zalo.ts
--      reportRecipientAllowed().
--   c. weekly_snapshots figures were unchecked (negative counts, completed > assigned, pct > 100).
--      → CHECK constraints matching the BR-03 formula's ranges.
--   d. FR-K03 audit covered only students, enrollments, guardian links and Zalo chats. Grades, assessments,
--      private notes and excusals by staff were not audited. → audit triggers; each audit row carries
--      student_id so delete_student_data() redacts it (FR-K02). Private note bodies are never copied into
--      the audit log (centre_manager has audit.read but not note.private).
--   e. task_edits.tenant_id had no foreign key. → composite FK (tenant_id, task_id) → tasks.
--   f. memberships.role_id could point at a tenant-specific role of ANOTHER tenant (R3). → trigger.
--   g. Contact fields accepted anything. → format CHECKs (lenient phone, basic email), NOT VALID so
--      legacy rows are kept but every new or edited row is checked.
--   h. tenants.settings (every time rule, NFR-M02) accepted any JSON, e.g. 5 reminders a day or a reminder
--      at 23:00 inside the hard quiet hours (BR-08). → trigger tenants_settings_validate (hard limits only;
--      domain/reminders.ts validateReminderSettings stays the richer UI check).
-- =============================================================================================

-- a. Grades ---------------------------------------------------------------------------------------
create or replace function app.round_ielts(p_avg numeric) returns numeric language sql immutable as $$
  select case
    when p_avg - floor(p_avg) < 0.25 then floor(p_avg)
    when p_avg - floor(p_avg) < 0.75 then floor(p_avg) + 0.5
    else floor(p_avg) + 1
  end;
$$;

create or replace function app.is_band(p jsonb) returns boolean language sql immutable as $$
  select jsonb_typeof(p) = 'number' and (p::text)::numeric between 0 and 9 and (p::text)::numeric * 2 = trunc((p::text)::numeric * 2);
$$;

create or replace function app.grades_criteria() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_skill public.skill; v_keys text[]; v_avg numeric;
begin
  if new.criteria is null and new.overall is null then return new; end if; -- comment-only grading
  select t.skill into v_skill from public.submissions s join public.tasks t on t.id = s.task_id where s.id = new.submission_id;
  v_keys := case v_skill when 'writing' then array['TA', 'CC', 'LR', 'GRA'] when 'speaking' then array['FC', 'LR', 'GRA', 'P'] end;
  if new.criteria is null or new.overall is null or v_keys is null
     or jsonb_typeof(new.criteria) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(new.criteria) k) <> (select array_agg(k order by k) from unnest(v_keys) k)
     or exists (select 1 from jsonb_each(new.criteria) e where not app.is_band(e.value)) then
    perform app.raise_error('grade.criteria_invalid', jsonb_build_object('submission_id', new.submission_id, 'skill', v_skill, 'expected', v_keys));
  end if;
  select avg((e.value::text)::numeric) into v_avg from jsonb_each(new.criteria) e;
  if new.overall <> app.round_ielts(v_avg) then
    perform app.raise_error('grade.criteria_invalid', jsonb_build_object('submission_id', new.submission_id,
      'overall', new.overall, 'expected_overall', app.round_ielts(v_avg)));
  end if;
  return new;
end $$;
create trigger grades_criteria before insert or update of criteria, overall, submission_id on public.grades
  for each row execute function app.grades_criteria();

-- b. Consent before any guardian delivery -----------------------------------------------------------
create or replace function app.report_deliveries_consent() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ok boolean;
begin
  if new.guardian_link_id is null then return new; end if; -- the student's own copy (FR-H06)
  if tg_op = 'UPDATE' and not (new.status = 'pending' and old.status <> 'pending') then return new; end if; -- only re-sends
  select gl.consent_at is not null and gl.revoked_at is null
         and (s.birth_year is null
              or extract(year from now() at time zone app.tenant_tz(s.tenant_id))::int - s.birth_year < 18
              or s.adult_report_opt_in)
    into v_ok
    from public.guardian_links gl join public.students s on s.id = gl.student_id
   where gl.id = new.guardian_link_id;
  if not coalesce(v_ok, false) then
    perform app.raise_error('report.consent_required', jsonb_build_object('guardian_link_id', new.guardian_link_id, 'report_id', new.report_id));
  end if;
  return new;
end $$;
create trigger report_deliveries_consent before insert or update of status on public.report_deliveries
  for each row execute function app.report_deliveries_consent();

-- c. Snapshot ranges (BR-03) -------------------------------------------------------------------------
alter table public.weekly_snapshots
  add constraint weekly_snapshots_counts_non_negative check (assigned >= 0 and excused >= 0 and completed >= 0 and on_time >= 0),
  add constraint weekly_snapshots_excused_le_assigned check (excused <= assigned),
  add constraint weekly_snapshots_completed_le_assignable check (completed <= assigned - excused),
  add constraint weekly_snapshots_on_time_le_completed check (on_time <= completed),
  add constraint weekly_snapshots_pct_range check (completion_pct between 0 and 100 and on_time_pct between 0 and 100),
  add constraint weekly_snapshots_pct_null_iff_nothing_assignable
    check ((assigned - excused = 0) = (completion_pct is null) and (completion_pct is null) = (on_time_pct is null));

-- d. Audit trail (FR-K03) ----------------------------------------------------------------------------
-- Generic audit with an explicit student_id in before/after so FR-K02 redaction finds the rows.
create or replace function app.audit_with_student() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_student uuid := coalesce((v_row ->> 'student_id')::uuid,
                             (select s.student_id from public.submissions s where s.id = (v_row ->> 'submission_id')::uuid));
  v_hide text[] := case tg_table_name when 'teacher_notes' then array['body'] else array[]::text[] end;
begin
  -- During a lawful erasure (FR-K02) the cascade must not copy personal data back into the audit log;
  -- deletion_log records the erasure itself.
  if current_setting('app.allow_redaction', true) = 'on' then return coalesce(new, old); end if;
  insert into public.audit_log (tenant_id, actor_id, action, entity, entity_id, before, after)
  values ((v_row ->> 'tenant_id')::uuid, auth.uid(), lower(tg_op), tg_table_name, (v_row ->> 'id')::uuid,
          case when tg_op in ('UPDATE', 'DELETE') then (to_jsonb(old) - v_hide) || jsonb_build_object('student_id', v_student) end,
          case when tg_op in ('INSERT', 'UPDATE') then (to_jsonb(new) - v_hide) || jsonb_build_object('student_id', v_student) end);
  return coalesce(new, old);
end $$;

create trigger grades_audit after insert or update or delete on public.grades
  for each row execute function app.audit_with_student();
create trigger assessments_audit after insert or update or delete on public.assessments
  for each row execute function app.audit_with_student();
create trigger teacher_notes_audit after insert or update or delete on public.teacher_notes
  for each row execute function app.audit_with_student();

-- Submissions change on every student save; only staff decisions (excuse / un-excuse) are audited.
create or replace function app.audit_submission_excusal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (old.status = 'excused') <> (new.status = 'excused') then
    insert into public.audit_log (tenant_id, actor_id, action, entity, entity_id, before, after)
    values (new.tenant_id, auth.uid(), case when new.status = 'excused' then 'excuse' else 'unexcuse' end, 'submissions', new.id,
            jsonb_build_object('status', old.status, 'student_id', old.student_id, 'task_id', old.task_id),
            jsonb_build_object('status', new.status, 'student_id', new.student_id, 'task_id', new.task_id));
  end if;
  return null;
end $$;
create trigger submissions_audit_excusal after update of status on public.submissions
  for each row execute function app.audit_submission_excusal();

-- e. task_edits tenant consistency ----------------------------------------------------------------------
alter table public.task_edits
  add constraint task_edits_task_same_tenant foreign key (tenant_id, task_id) references public.tasks (tenant_id, id) on delete cascade;

-- f. Membership roles stay inside the tenant ---------------------------------------------------------------
create or replace function app.memberships_role_tenant() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.roles r where r.id = new.role_id and r.tenant_id is not null and r.tenant_id <> new.tenant_id) then
    perform app.raise_error('membership.role_foreign_tenant', jsonb_build_object('role_id', new.role_id, 'tenant_id', new.tenant_id));
  end if;
  return new;
end $$;
create trigger memberships_role_tenant before insert or update of role_id, tenant_id on public.memberships
  for each row execute function app.memberships_role_tenant();

-- g. Contact formats (lenient: digits, spaces, + . - ( ); basic e-mail shape) ------------------------------
alter table public.students
  add constraint students_email_format check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') not valid,
  add constraint students_phone_format check (phone is null or phone ~ '^\+?[0-9][0-9 .()-]{7,19}$') not valid;
alter table public.guardians
  add constraint guardians_email_format check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') not valid,
  add constraint guardians_phone_format check (phone is null or phone ~ '^\+?[0-9][0-9 .()-]{7,19}$') not valid,
  add constraint guardians_full_name_length check (length(full_name) between 1 and 120) not valid;

-- h. Tenant settings: hard limits and formats (BR-08, NFR-M02) ------------------------------------------
create or replace function app.is_hhmm(p text) returns boolean language sql immutable as $$
  select p ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$';
$$;

create or replace function app.tenants_settings_validate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare s jsonb := new.settings; v_bad text[] := '{}'; v_path text[]; v_time text;
begin
  if tg_op = 'UPDATE' and new.settings is not distinct from old.settings then return new; end if;
  if jsonb_typeof(s) <> 'object' then v_bad := array_append(v_bad, 'settings'); else
    if s ? 'timezone' and not exists (select 1 from pg_timezone_names where name = s ->> 'timezone') then v_bad := array_append(v_bad, 'timezone'); end if;
    if s ? 'maxRemindersPerDay' and not coalesce((s ->> 'maxRemindersPerDay') ~ '^[0-2]$', false) then v_bad := array_append(v_bad, 'maxRemindersPerDay'); end if;
    if s #>> '{report,mode}' is not null and s #>> '{report,mode}' not in ('auto_send', 'review_first') then v_bad := array_append(v_bad, 'report.mode'); end if;
    if s #>> '{cutoff,isoDow}' is not null and not coalesce((s #>> '{cutoff,isoDow}') ~ '^[1-7]$', false) then v_bad := array_append(v_bad, 'cutoff.isoDow'); end if;
    foreach v_path slice 1 in array array[
      array['defaultDueTime', ''], array['cutoff', 'time'], array['reminderTimes', 'morning'], array['reminderTimes', 'evening'],
      array['quietHours', 'start'], array['quietHours', 'end'], array['report', 'draftTime'], array['report', 'reviewReminderTime'],
      array['report', 'sendTime'], array['alerts', 'digestTime'], array['alerts', 'lowCompletion']]
    loop
      v_time := case when v_path[2] = '' then s ->> v_path[1]
                     when v_path[2] = 'lowCompletion' then s #>> '{alerts,lowCompletion,time}'
                     else s #>> v_path end;
      if v_time is not null and not app.is_hhmm(v_time) then v_bad := array_append(v_bad, array_to_string(v_path, '.')); end if;
    end loop;
    -- BR-08 hard quiet hours 22:00–07:00: reminders may move, but never into that window.
    foreach v_time in array array[s #>> '{reminderTimes,morning}', s #>> '{reminderTimes,evening}'] loop
      if v_time is not null and app.is_hhmm(v_time) and (v_time < '07:00' or v_time >= '22:00') then
        v_bad := array_append(v_bad, ('reminder_in_quiet_hours:' || v_time));
      end if;
    end loop;
  end if;
  if cardinality(v_bad) > 0 then
    perform app.raise_error('settings.invalid', jsonb_build_object('fields', to_jsonb(v_bad)));
  end if;
  return new;
end $$;
create trigger tenants_settings_validate before insert or update of settings on public.tenants
  for each row execute function app.tenants_settings_validate();

revoke all on function app.round_ielts(numeric), app.is_band(jsonb), app.is_hhmm(text) from public, anon;
grant execute on function app.round_ielts(numeric), app.is_band(jsonb), app.is_hhmm(text) to authenticated, service_role;
