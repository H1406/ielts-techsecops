-- Web homework (FR-HW, CLAUDE.md §6 "HW"): teachers assign a homework task to one or more classes from the web,
-- with an online question set (MCQ single/multi, True/False/Not given, Yes/No/Not given, gap fill) that is
-- auto-graded, and/or image uploads as evidence (Writing photos, already in FR-D02). A homework item IS a task
-- of the class's weekly challenge, so BR-01..BR-05 and the single BR-03 completion formula apply unchanged.
--
-- Answer keys live in task_questions, which students can never select (no student policy). Students read
-- questions and submit attempts only through the `api` Edge Function (GET /api/homework/{id}/quiz,
-- POST /api/homework/{id}/attempts), which scores with domain/quiz.ts and writes through the service-role
-- RPCs below. Staff write homework through hw_create_homework / hw_update_homework (permission-checked here).

-- Quiz settings on the task (FR-E03/E05 subset).
alter table public.tasks
  add column max_attempts  int check (max_attempts between 1 and 10),          -- null = unlimited practice
  add column answer_reveal text not null default 'after_due'
    check (answer_reveal in ('after_due', 'after_submit', 'never'));

-- Questions with keys. id is stable across edits so stored answers can be re-scored.
create table public.task_questions (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  task_id      uuid not null,
  position     int not null default 0,
  kind         text not null check (kind in ('single', 'multi', 'tfng', 'ynng', 'gap')),
  prompt       text not null check (length(prompt) between 1 and 2000),
  options      jsonb,                         -- single/multi: ["A", "B", ...]
  answer       jsonb not null,                -- key; never returned to a student before the reveal rule allows
  word_limit   int check (word_limit between 1 and 5),
  explanation  text,
  points       int not null default 1 check (points between 1 and 10),
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, task_id) references public.tasks (tenant_id, id) on delete cascade,
  check (kind not in ('single', 'multi') or jsonb_typeof(options) = 'array')
);
create index task_questions_task on public.task_questions (task_id, position);
alter table public.task_questions enable row level security;

create or replace function app.task_class(p_task uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select c.class_id from public.tasks t join public.challenges c on c.id = t.challenge_id where t.id = p_task;
$$;

-- Staff of the class only. Students have NO policy: keys are unreachable through PostgREST (BR-06, FR-E05).
create policy task_questions_staff_read on public.task_questions for select to authenticated
  using (app.can_class(app.task_class(task_id), 'class.read'));
create policy task_questions_staff_write on public.task_questions for all to authenticated
  using (app.can_class(app.task_class(task_id), 'challenge.write'))
  with check (app.can_class(app.task_class(task_id), 'challenge.write'));

-- Quiz attempts are submission versions with answers + score (FR-D05: all versions kept, the last one counts).
alter table public.submission_versions
  add column answers   jsonb,
  add column score     int check (score >= 0),
  add column max_score int check (max_score >= 0),
  add constraint submission_versions_quiz_shape check ((answers is null) = (score is null) and (score is null) = (max_score is null));

-- Permission probe for class-scoped staff (TA scope), used by the API like my_has_perm.
create or replace function public.my_can_class(p_class uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.can_class(p_class, p_perm);
$$;

-- ---------------------------------------------------------------------------------------------
-- Staff: create / update homework (caller JWT; permission checked per class, TA scope respected)
-- ---------------------------------------------------------------------------------------------

-- Replace a task's question set. Ids that already belong to this task are kept (answers stay comparable);
-- any other id gets a fresh uuid, so a caller can never touch another task's questions.
create or replace function app.hw_replace_questions(p_task uuid, p_questions jsonb) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_q jsonb; v_pos int := 0; v_id uuid;
begin
  select tenant_id into v_tenant from public.tasks where id = p_task;
  delete from public.task_questions
   where task_id = p_task
     and id not in (select app.safe_uuid(q ->> 'id') from jsonb_array_elements(coalesce(p_questions, '[]')) q where app.safe_uuid(q ->> 'id') is not null);
  for v_q in select * from jsonb_array_elements(coalesce(p_questions, '[]')) loop
    v_id := app.safe_uuid(v_q ->> 'id');
    if v_id is not null and exists (select 1 from public.task_questions where id = v_id and task_id = p_task) then
      update public.task_questions
         set position = v_pos, kind = v_q ->> 'kind', prompt = v_q ->> 'prompt', options = v_q -> 'options',
             answer = v_q -> 'answer', word_limit = (v_q ->> 'wordLimit')::int, explanation = nullif(v_q ->> 'explanation', ''),
             points = coalesce((v_q ->> 'points')::int, 1)
       where id = v_id;
    else
      insert into public.task_questions (tenant_id, task_id, position, kind, prompt, options, answer, word_limit, explanation, points)
      values (v_tenant, p_task, v_pos, v_q ->> 'kind', v_q ->> 'prompt', v_q -> 'options', v_q -> 'answer',
              (v_q ->> 'wordLimit')::int, nullif(v_q ->> 'explanation', ''), coalesce((v_q ->> 'points')::int, 1));
    end if;
    v_pos := v_pos + 1;
  end loop;
  return v_pos;
end $$;

-- Prompt images must live in the task's own tenant folder (task-media/<tenant_id>/...), so a task can never
-- expose another tenant's file through the student read policy below.
create or replace function app.hw_media_ok(p_tenant uuid, p_media jsonb) returns boolean
language sql immutable as $$
  select coalesce(bool_and(m ->> 'path' is null or (m ->> 'path') like p_tenant::text || '/%'), true)
    from jsonb_array_elements(coalesce(p_media, '[]')) m;
$$;

-- Create one homework task per class. Input (already validated by the API with domain/quiz.ts):
-- { classIds[], taskDate, dueTime 'HH:MM', skill, evidenceType, title, prompt, promptMedia[], estMinutes, minWords,
--   minAudioSeconds, maxAttempts, answerReveal, releaseNow, theme, questions[] }
-- The task joins the class's challenge for that week (created as 'scheduled' when missing). It is released now
-- when asked or when its day has arrived, unless the week's challenge is still a draft (then it is released with
-- the challenge). Returns [{ classId, taskId, released }].
create or replace function public.hw_create_homework(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_class uuid; v_tenant uuid; v_tz text; v_date date := (p ->> 'taskDate')::date; v_week date := app.week_start_of((p ->> 'taskDate')::date);
  v_ch public.challenges; v_task uuid; v_release boolean; v_out jsonb := '[]'::jsonb;
begin
  if jsonb_array_length(coalesce(p -> 'classIds', '[]')) = 0 then
    raise exception 'classIds required' using errcode = '22023';
  end if;
  for v_class in select app.safe_uuid(x) from jsonb_array_elements_text(p -> 'classIds') x loop
    if v_class is null or not app.can_class(v_class, 'challenge.write') then
      raise exception 'not allowed for class %', v_class using errcode = '42501';
    end if;
    select tenant_id into v_tenant from public.classes where id = v_class and archived_at is null;
    if v_tenant is null then raise exception 'class archived or missing' using errcode = '42501'; end if;
    v_tz := app.tenant_tz(v_tenant);
    if not app.hw_media_ok(v_tenant, p -> 'promptMedia') then
      raise exception 'prompt image outside the tenant folder' using errcode = '42501';
    end if;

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

-- Update a homework task: content, due time, quiz settings and (when present) its questions. Date and class
-- are fixed (move = delete + create). Released-task edits are logged by tasks_log_edit (FR-C07); a question
-- change on a released task is logged here too, which also notifies the students (task_edits trigger).
create or replace function public.hw_update_homework(p_task uuid, p jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t public.tasks; v_tz text; v_before jsonb;
begin
  select * into v_t from public.tasks where id = p_task;
  if not found or not app.can_class(app.task_class(p_task), 'challenge.write') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_tz := app.tenant_tz(v_t.tenant_id);
  if not app.hw_media_ok(v_t.tenant_id, p -> 'promptMedia') then
    raise exception 'prompt image outside the tenant folder' using errcode = '42501';
  end if;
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

-- ---------------------------------------------------------------------------------------------
-- Service role (api Edge Function only): student quiz context and attempt recording
-- ---------------------------------------------------------------------------------------------

-- Everything the API needs to show or score a quiz for p_user, or null when the task is not theirs
-- (not enrolled in the class, not released, not a student). Includes keys: the API strips them (domain/quiz.ts).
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
   where s.user_id = p_user and s.tenant_id = v_t.tenant_id
   limit 1;
  if v_student is null then return null; end if;
  perform app.ensure_submissions(p_task);
  select * into v_sub from public.submissions where task_id = p_task and student_id = v_student;
  if not found then return null; end if; -- enrolled after the task day: not assigned to them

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

-- Record one scored attempt (BR-04: an online attempt submitted is the evidence; BR-05/FR-D05 classification as
-- in submit_work). Serialised per submission (FOR UPDATE) so the attempt cap holds under concurrent submits.
-- Errors: 42501 not allowed / closed, P0001 'attempts_exhausted', 22023 'no_questions'.
create or replace function public.hw_record_attempt(p_task uuid, p_user uuid, p_answers jsonb, p_score int, p_max_score int)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_t public.tasks; v_week date; v_sub public.submissions; v_used int; v_status public.submission_status; v_now timestamptz := now();
begin
  select * into v_t from public.tasks where id = p_task and released_at is not null and released_at <= v_now;
  if not found or v_t.evidence_type <> 'auto_graded' then raise exception 'task not available' using errcode = '42501'; end if;
  if not exists (select 1 from public.task_questions where task_id = p_task) then
    raise exception 'no_questions' using errcode = '22023';
  end if;
  select s.* into v_sub from public.submissions s join public.students st on st.id = s.student_id
   where s.task_id = p_task and st.user_id = p_user for update of s;
  if not found then raise exception 'task not available' using errcode = '42501'; end if;
  if v_sub.status in ('graded', 'excused') then raise exception 'closed' using errcode = '42501'; end if;

  select count(*) into v_used from public.submission_versions where submission_id = v_sub.id and answers is not null and not is_draft;
  if v_t.max_attempts is not null and v_used >= v_t.max_attempts then
    raise exception 'attempts_exhausted' using errcode = 'P0001';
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

-- Weekly cutoff instant for the staff homework view (BR-05).
create or replace function public.hw_cutoff(p_tenant uuid, p_week_start date) returns timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select app.week_cutoff(p_tenant, p_week_start);
$$;

-- In-progress marker for a quiz the student has opened (BR-02 "opened or draft saved").
create or replace function public.hw_mark_started(p_task uuid, p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.submissions s set status = 'in_progress'
    from public.students st
   where st.id = s.student_id and st.user_id = p_user and s.task_id = p_task and s.status = 'not_started';
$$;

revoke all on function public.hw_student_context(uuid, uuid), public.hw_record_attempt(uuid, uuid, jsonb, int, int),
  public.hw_mark_started(uuid, uuid), public.hw_cutoff(uuid, date) from public, anon, authenticated;
grant execute on function public.hw_student_context(uuid, uuid), public.hw_record_attempt(uuid, uuid, jsonb, int, int),
  public.hw_mark_started(uuid, uuid), public.hw_cutoff(uuid, date) to service_role;
revoke all on function public.hw_create_homework(jsonb), public.hw_update_homework(uuid, jsonb), public.my_can_class(uuid, text) from public, anon;
grant execute on function public.hw_create_homework(jsonb), public.hw_update_homework(uuid, jsonb), public.my_can_class(uuid, text) to authenticated;
revoke all on function app.hw_replace_questions(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Storage: images attached to a homework prompt (e.g. a Writing Task 1 chart).
-- Path: task-media/<tenant_id>/<uuid>.<ext>; tasks.prompt_media holds { "type": "image", "path": "<path>" }.
-- Staff with challenge.write upload; a student may read an image only if it is attached to a task they can
-- see (tasks RLS: released + enrolled), so images of unreleased or other classes' homework stay private (SEC-08).
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('task-media', 'task-media', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy task_media_staff_rw on storage.objects for all to authenticated
  using (bucket_id = 'task-media' and app.has_perm(app.safe_uuid((storage.foldername(name))[1]), 'challenge.write'))
  with check (bucket_id = 'task-media' and app.has_perm(app.safe_uuid((storage.foldername(name))[1]), 'challenge.write'));
create policy task_media_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'task-media' and app.has_perm(app.safe_uuid((storage.foldername(name))[1]), 'class.read'));
create policy task_media_student_read on storage.objects for select to authenticated
  using (bucket_id = 'task-media'
         and exists (select 1 from public.tasks t
                      where t.prompt_media @> jsonb_build_array(jsonb_build_object('path', storage.objects.name))));
