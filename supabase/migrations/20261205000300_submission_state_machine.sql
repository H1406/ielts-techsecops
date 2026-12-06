-- =============================================================================================
-- Audit item 2: BR-02 / BR-04 enforced by the database for every writer, not only by the RPCs.
--
-- PROBLEM
--   * Policy submissions_staff_update lets any holder of submission.grade UPDATE every column of
--     submissions through PostgREST. A teacher or assistant could set 'submitted' with no evidence,
--     'graded' with no grade, 'missed' by hand, rewrite evidence_at (turning late work on-time), or move
--     a graded submission back to 'not_started'. Only the student RPCs checked BR-02/BR-04/BR-05.
--   * Nothing tied status to the columns that prove it (evidence_at, graded_at, excused_by).
--   * 'self_marked' was only blocked for W/S/R/L inside self_mark(); any other path could set it (BR-04).
--   * A grade could be inserted for a not_started submission or a reading/vocabulary task (FR-F02).
--
-- WHAT THIS MIGRATION DOES
--   1. CHECK constraints linking status to its proof (status ⇒ evidence_at / graded_at / excused_by).
--   2. Trigger submissions_transition: the BR-02 state machine for every writer.
--        not_started → in_progress | submitted | late | self_marked | missed | excused
--        in_progress → submitted | late | self_marked | missed | excused
--        submitted | late | self_marked | missed → graded | excused
--        graded → excused
--        excused → any non-graded state (un-excuse)
--      Also BR-04: 'self_marked' only on tasks whose evidence_type is 'self_mark'.
--   3. Direct client updates (role authenticated, i.e. PostgREST, not the SECURITY DEFINER RPCs) may only
--      excuse or un-excuse. Excusing stamps excused_by = auth.uid(); un-excusing recomputes the status from
--      the evidence (BR-05) instead of trusting the client. Any other column change is rejected.
--   4. Trigger grades_validate: a grade needs a submission that was handed in (submitted / late / missed
--      practice / already graded) on a Writing or Speaking task.
-- =============================================================================================

-- Existing rows that would break the new constraints are repaired first (none expected; kept for safety).
update public.submissions set graded_at = coalesce(graded_at, updated_at) where status = 'graded' and graded_at is null;

alter table public.submissions
  add constraint submissions_done_has_evidence
    check (status not in ('submitted', 'late', 'self_marked') or evidence_at is not null),
  add constraint submissions_not_started_has_no_evidence
    check (status <> 'not_started' or evidence_at is null),
  add constraint submissions_graded_has_time
    check (status <> 'graded' or graded_at is not null);
-- excused_by is only required for new excusals (older rows may predate the column being filled).
alter table public.submissions
  add constraint submissions_excused_has_actor check (status <> 'excused' or excused_by is not null) not valid;

create or replace function app.submission_transition_ok(p_from public.submission_status, p_to public.submission_status)
returns boolean language sql immutable as $$
  select p_from = p_to or case p_from
    when 'not_started' then p_to in ('in_progress', 'submitted', 'late', 'self_marked', 'missed', 'excused')
    when 'in_progress' then p_to in ('submitted', 'late', 'self_marked', 'missed', 'excused')
    when 'submitted'   then p_to in ('graded', 'excused')
    when 'late'        then p_to in ('graded', 'excused')
    when 'self_marked' then p_to in ('graded', 'excused')
    when 'missed'      then p_to in ('graded', 'excused')
    when 'graded'      then p_to in ('excused')
    when 'excused'     then p_to <> 'graded'
  end;
$$;

-- BR-05 status implied by the evidence (used when a teacher un-excuses).
create or replace function app.status_from_evidence(p_sub public.submissions) returns public.submission_status
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_sub.evidence_at is null and now() >= app.week_cutoff(t.tenant_id, c.week_start) then 'missed'::public.submission_status
    when p_sub.evidence_at is null and exists (select 1 from public.submission_versions v where v.submission_id = p_sub.id)
      then 'in_progress'
    when p_sub.evidence_at is null then 'not_started'
    when t.evidence_type = 'self_mark' then 'self_marked'
    when p_sub.evidence_at <= t.due_at then 'submitted'
    else 'late'
  end
  from public.tasks t join public.challenges c on c.id = t.challenge_id
  where t.id = p_sub.task_id;
$$;

-- NOT security definer on purpose: current_user must be the caller's role, so PostgREST updates
-- ('authenticated') are told apart from the SECURITY DEFINER RPCs and jobs (which run as the owner).
create or replace function app.submissions_transition() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_evidence public.evidence_type; v_client boolean := current_user in ('authenticated', 'anon');
begin
  if tg_op = 'UPDATE' and v_client then
    -- PostgREST callers: excuse / un-excuse only (BR-02 'excused' is teacher-only; students have no UPDATE policy).
    if (new.tenant_id, new.task_id, new.student_id, new.evidence_at, new.self_mark_note, new.late_reason, new.graded_at)
       is distinct from (old.tenant_id, old.task_id, old.student_id, old.evidence_at, old.self_mark_note, old.late_reason, old.graded_at)
       or (new.status is distinct from old.status and new.status <> 'excused' and old.status <> 'excused') then
      perform app.raise_error('submission.client_update_forbidden', jsonb_build_object('submission_id', old.id));
    end if;
    if new.status = 'excused' and old.status <> 'excused' then
      new.excused_by := auth.uid();
    elsif old.status = 'excused' and new.status <> 'excused' then
      new.status := app.status_from_evidence(new);
      new.excused_by := null;
    elsif new.excused_by is distinct from old.excused_by then
      perform app.raise_error('submission.client_update_forbidden', jsonb_build_object('submission_id', old.id));
    end if;
  end if;

  if tg_op = 'UPDATE' and not app.submission_transition_ok(old.status, new.status) then
    perform app.raise_error('submission.invalid_transition', jsonb_build_object('submission_id', old.id, 'from', old.status, 'to', new.status));
  end if;
  if tg_op = 'INSERT' and v_client and new.status <> 'not_started' then
    perform app.raise_error('submission.invalid_transition', jsonb_build_object('from', null, 'to', new.status));
  end if;

  if new.status = 'self_marked' then
    select evidence_type into v_evidence from public.tasks where id = new.task_id;
    if v_evidence is distinct from 'self_mark' then
      perform app.raise_error('submission.self_mark_not_allowed', jsonb_build_object('task_id', new.task_id, 'evidence_type', v_evidence));
    end if;
  end if;
  return new;
end $$;
create trigger submissions_transition before insert or update on public.submissions
  for each row execute function app.submissions_transition();

-- FR-F02: only handed-in Writing/Speaking work is graded.
create or replace function app.grades_validate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status public.submission_status; v_skill public.skill;
begin
  select s.status, t.skill into v_status, v_skill
    from public.submissions s join public.tasks t on t.id = s.task_id where s.id = new.submission_id;
  if v_skill not in ('writing', 'speaking') or v_status not in ('submitted', 'late', 'missed', 'graded') then
    perform app.raise_error('grade.not_gradable', jsonb_build_object('submission_id', new.submission_id, 'status', v_status, 'skill', v_skill));
  end if;
  if v_status = 'missed' and not exists (select 1 from public.submission_versions v where v.submission_id = new.submission_id and not v.is_draft) then
    perform app.raise_error('grade.not_gradable', jsonb_build_object('submission_id', new.submission_id, 'status', v_status, 'reason', 'no_work'));
  end if;
  return new;
end $$;
create trigger grades_validate before insert or update of submission_id on public.grades
  for each row execute function app.grades_validate();

revoke all on function app.submission_transition_ok(public.submission_status, public.submission_status),
  app.status_from_evidence(public.submissions) from public, anon;
-- Called inside the (invoker) trigger when staff update through PostgREST.
grant execute on function app.submission_transition_ok(public.submission_status, public.submission_status),
  app.status_from_evidence(public.submissions) to authenticated, service_role;
