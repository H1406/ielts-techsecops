-- Challenges, tasks, submissions, grading, assessments (FR-C, FR-D, FR-F, FR-J; BR-01..BR-05, BR-07).

-- Band value 0..9 in steps of 0.5 (FR-J01).
create domain public.band as numeric(2,1)
  check (value between 0 and 9 and value * 2 = trunc(value * 2));

create type public.challenge_status as enum ('draft', 'scheduled', 'running', 'closed');
create type public.release_mode as enum ('daily', 'all_at_publish');
create type public.skill as enum ('reading', 'listening', 'writing', 'speaking', 'vocabulary', 'self_study');
create type public.evidence_type as enum ('text_or_photo', 'audio', 'auto_graded', 'self_mark');
create type public.submission_status as enum (
  'not_started', 'in_progress', 'submitted', 'late', 'self_marked', 'graded', 'excused', 'missed'
);
create type public.assessment_kind as enum ('baseline', 'mock', 'real_exam');

-- Tenant-local time helpers ---------------------------------------------------
create or replace function app.tenant_tz(p_tenant uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(settings ->> 'timezone', 'Asia/Ho_Chi_Minh') from public.tenants where id = p_tenant;
$$;

-- BR-05: the weekly cutoff instant (default Sunday 12:00 local) for the week starting p_week_start (Monday).
create or replace function app.week_cutoff(p_tenant uuid, p_week_start date) returns timestamptz
language sql stable security definer set search_path = public, pg_temp as $$
  select ((p_week_start + (coalesce((t.settings #>> '{cutoff,isoDow}')::int, 7) - 1))::timestamp
          + coalesce(t.settings #>> '{cutoff,time}', '12:00')::time)
         at time zone coalesce(t.settings ->> 'timezone', 'Asia/Ho_Chi_Minh')
  from public.tenants t where t.id = p_tenant;
$$;

create or replace function app.week_start_of(p_day date) returns date
language sql immutable as $$ select p_day - (extract(isodow from p_day)::int - 1) $$;

-- Templates --------------------------------------------------------------------
create table public.challenge_templates (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  name        text not null,
  -- {theme, vocab:[{term,meaning,example}], tasks:[{dayOffset 0..5, skill, prompt, evidenceType, estMinutes, ...}]}
  payload     jsonb not null,
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now()
);

create table public.challenges (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  class_id     uuid not null,
  week_start   date not null check (extract(isodow from week_start) = 1), -- BR-01: Monday
  theme        text not null,
  status       public.challenge_status not null default 'draft',
  release_mode public.release_mode not null default 'daily',
  template_id  uuid references public.challenge_templates (id) on delete set null,
  published_at timestamptz,
  created_by   uuid references auth.users (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, class_id) references public.classes (tenant_id, id) on delete cascade,
  unique (class_id, week_start),
  unique (tenant_id, id)
);
create trigger challenges_touch before update on public.challenges for each row execute function app.touch_updated_at();

create table public.challenge_vocab (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  challenge_id  uuid not null,
  term          text not null,
  meaning       text,
  example       text,
  position      int not null default 0,
  foreign key (tenant_id, challenge_id) references public.challenges (tenant_id, id) on delete cascade
);

-- R/L material (R2, FR-E01). Present now so tasks can reference it without a rewrite.
create table public.materials (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants (id) on delete cascade,
  title        text not null,
  kind         text not null check (kind in ('reading_passage', 'audio', 'transcript', 'question_set', 'other')),
  storage_path text,
  body         text,
  questions    jsonb, -- R2 question set + answers
  created_at   timestamptz not null default now(),
  unique (tenant_id, id)
);

create table public.tasks (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  challenge_id      uuid not null,
  task_date         date not null,
  skill             public.skill not null,
  title             text not null,
  prompt            text not null default '',
  prompt_media      jsonb not null default '[]'::jsonb,  -- [{type:"image"|"link", url}]
  material_id       uuid,
  evidence_type     public.evidence_type not null,
  est_minutes       int not null check (est_minutes between 1 and 240),
  due_at            timestamptz not null,
  min_words         int check (min_words > 0),
  min_audio_seconds int check (min_audio_seconds > 0),
  position          int not null default 0,
  released_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (tenant_id, challenge_id) references public.challenges (tenant_id, id) on delete cascade,
  foreign key (tenant_id, material_id) references public.materials (tenant_id, id),
  check (extract(isodow from task_date) between 1 and 6), -- BR-01: never Sunday
  -- BR-04: self-mark only for self-study/vocabulary; W/S/R/L need real evidence.
  check (
    (skill in ('vocabulary', 'self_study'))
    or (skill = 'writing'  and evidence_type = 'text_or_photo')
    or (skill = 'speaking' and evidence_type = 'audio')
    or (skill in ('reading', 'listening') and evidence_type = 'auto_graded')
  ),
  unique (tenant_id, id)
);
create index tasks_challenge_date on public.tasks (challenge_id, task_date);
create trigger tasks_touch before update on public.tasks for each row execute function app.touch_updated_at();

-- BR-01 / BR-05: task date within its challenge week; due not after the weekly cutoff and not before the task day.
create or replace function app.tasks_validate() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_week date;
  v_tz text;
begin
  select week_start into v_week from public.challenges where id = new.challenge_id;
  if new.task_date < v_week or new.task_date > v_week + 5 then
    raise exception 'task_date must fall Monday–Saturday of the challenge week' using errcode = '23514';
  end if;
  v_tz := app.tenant_tz(new.tenant_id);
  if new.due_at > app.week_cutoff(new.tenant_id, v_week) then
    raise exception 'due_at cannot be after the weekly cutoff (BR-05)' using errcode = '23514';
  end if;
  if new.due_at < (new.task_date::timestamp at time zone v_tz) then
    raise exception 'due_at cannot be before the task day' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger tasks_validate before insert or update on public.tasks
  for each row execute function app.tasks_validate();

-- FR-C07: log edits to released tasks.
create table public.task_edits (
  id         bigint generated always as identity primary key,
  tenant_id  uuid not null,
  task_id    uuid not null references public.tasks (id) on delete cascade,
  editor_id  uuid,
  before     jsonb not null,
  after      jsonb not null,
  at         timestamptz not null default now()
);

create or replace function app.tasks_log_edit() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.released_at is not null
     and (old.prompt, old.title, old.due_at, old.prompt_media) is distinct from (new.prompt, new.title, new.due_at, new.prompt_media) then
    insert into public.task_edits (tenant_id, task_id, editor_id, before, after)
    values (new.tenant_id, new.id, auth.uid(),
            jsonb_build_object('title', old.title, 'prompt', old.prompt, 'due_at', old.due_at, 'prompt_media', old.prompt_media),
            jsonb_build_object('title', new.title, 'prompt', new.prompt, 'due_at', new.due_at, 'prompt_media', new.prompt_media));
    -- Student notification is queued by the scheduler from task_edits (FR-C07).
  end if;
  return new;
end $$;
create trigger tasks_log_edit after update on public.tasks for each row execute function app.tasks_log_edit();

-- Submissions --------------------------------------------------------------------
create table public.submissions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  task_id       uuid not null,
  student_id    uuid not null,
  status        public.submission_status not null default 'not_started',
  -- FR-D05: time of the first version that met the evidence rule. Late/on-time is decided from this.
  evidence_at   timestamptz,
  self_mark_note text,
  late_reason   text check (late_reason in ('busy_exam', 'forgot', 'too_hard', 'unclear', 'network_device', 'other')),
  excused_by    uuid references auth.users (id),
  graded_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, task_id) references public.tasks (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  unique (task_id, student_id),
  unique (tenant_id, id)
);
create index submissions_student on public.submissions (student_id, status);
create trigger submissions_touch before update on public.submissions for each row execute function app.touch_updated_at();

create table public.submission_versions (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  submission_id  uuid not null,
  body_text      text,
  word_count     int,
  file_paths     text[] not null default '{}', -- storage paths: <tenant_id>/<student_id>/<submission_id>/...
  audio_seconds  int,
  is_draft       boolean not null default false,
  created_at     timestamptz not null default now(),
  foreign key (tenant_id, submission_id) references public.submissions (tenant_id, id) on delete cascade
);
create index submission_versions_sub on public.submission_versions (submission_id, created_at desc);

create table public.grades (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  submission_id  uuid not null unique,
  -- W: {"TA":6.5,"CC":6,"LR":6,"GRA":5.5}; S: {"FC":..,"LR":..,"GRA":..,"P":..}; null = comment only (FR-F02)
  criteria       jsonb,
  overall        public.band,
  comment        text,
  graded_by      uuid references auth.users (id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, submission_id) references public.submissions (tenant_id, id) on delete cascade
);

create or replace function app.grades_mark_submission() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.submissions set status = 'graded', graded_at = now() where id = new.submission_id;
  return new;
end $$;
create trigger grades_mark_submission after insert on public.grades
  for each row execute function app.grades_mark_submission();

create table public.assessments (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  student_id  uuid not null,
  kind        public.assessment_kind not null,
  taken_on    date not null,
  overall     public.band,
  reading     public.band,
  listening   public.band,
  writing     public.band,
  speaking    public.band,
  note        text,
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade
);
create index assessments_student on public.assessments (student_id, taken_on);

-- Create one submission row per actively enrolled student when a task is released (domain: "1 task → 1 submission per student").
create or replace function app.ensure_submissions(p_task uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count int;
begin
  insert into public.submissions (tenant_id, task_id, student_id)
  select t.tenant_id, t.id, e.student_id
  from public.tasks t
  join public.challenges c on c.id = t.challenge_id
  join public.enrollments e on e.class_id = c.class_id and e.status = 'active'
       and e.joined_on <= t.task_date and (e.left_on is null or e.left_on > t.task_date)
  where t.id = p_task
  on conflict (task_id, student_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- Student write paths (RPC). Students never update submissions directly; these enforce BR-02/04/05.
-- The same rules exist in domain/submission.ts (used by UI and scheduler); SQL tests cover both.
-- ---------------------------------------------------------------------------
create or replace function app.my_submission(p_task uuid) returns public.submissions
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub public.submissions;
begin
  select s.* into v_sub
  from public.submissions s
  where s.task_id = p_task and s.student_id in (select app.my_student_ids());
  if not found then
    -- create lazily if the student is enrolled and the task is released
    perform app.ensure_submissions(p_task);
    select s.* into v_sub from public.submissions s
    where s.task_id = p_task and s.student_id in (select app.my_student_ids());
  end if;
  if not found or not exists (select 1 from public.tasks t where t.id = p_task and t.released_at is not null and t.released_at <= now()) then
    raise exception 'task not available' using errcode = '42501';
  end if;
  return v_sub;
end $$;

create or replace function public.save_draft(p_task uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub public.submissions;
begin
  v_sub := app.my_submission(p_task);
  insert into public.submission_versions (tenant_id, submission_id, body_text, word_count, is_draft)
  values (v_sub.tenant_id, v_sub.id, p_body,
          coalesce(array_length(regexp_split_to_array(trim(p_body), '\s+'), 1), 0), true);
  update public.submissions set status = 'in_progress'
  where id = v_sub.id and status = 'not_started';
  return v_sub.id;
end $$;

-- BR-05 status for a qualifying submission at p_now. Mirrors domain/submission.ts classifySubmission().
create or replace function app.classify_submission(
  p_current public.submission_status, p_evidence public.evidence_type,
  p_now timestamptz, p_due timestamptz, p_cutoff timestamptz
) returns public.submission_status language sql immutable as $$
  select case
    when p_current in ('submitted', 'late', 'self_marked', 'missed', 'graded', 'excused') then p_current -- resubmission keeps status (FR-D05)
    when p_now >= p_cutoff then 'missed'::public.submission_status  -- practice after cutoff; frozen figures unaffected
    when p_evidence = 'self_mark' then 'self_marked'
    when p_now <= p_due then 'submitted'
    else 'late'
  end
$$;

-- Submit evidence. Returns the resulting status. Durable before returning (NFR-R03).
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

  if v_sub.status = 'graded' then
    raise exception 'already graded; resubmission closed (FR-D05)' using errcode = '42501';
  end if;
  if v_sub.status = 'excused' then
    raise exception 'task excused' using errcode = '42501';
  end if;

  -- BR-04 evidence rules
  v_min_audio := coalesce(v_task.min_audio_seconds,
                          (select (settings ->> 'minAudioSeconds')::int from public.tenants where id = v_task.tenant_id), 30);
  v_ok := case v_task.evidence_type
    when 'text_or_photo' then (v_words > 0 and v_words >= coalesce(v_task.min_words, 0))
                              or (coalesce(array_length(p_file_paths, 1), 0) between 1 and 5)
    when 'audio'         then coalesce(array_length(p_file_paths, 1), 0) >= 1 and coalesce(p_audio_seconds, 0) >= v_min_audio
    when 'auto_graded'   then false -- R2: submitted through the R/L attempt flow
    when 'self_mark'     then true
  end;
  if not v_ok then
    raise exception 'evidence does not meet the task rule (BR-04)' using errcode = '22023';
  end if;

  insert into public.submission_versions (tenant_id, submission_id, body_text, word_count, file_paths, audio_seconds)
  values (v_sub.tenant_id, v_sub.id, p_body, v_words, p_file_paths, p_audio_seconds);

  -- BR-05 using the FIRST qualifying evidence time (FR-D05)
  v_status := app.classify_submission(v_sub.status, v_task.evidence_type, v_now, v_task.due_at,
                                      app.week_cutoff(v_task.tenant_id, v_week));

  update public.submissions
     set status = v_status,
         evidence_at = coalesce(evidence_at, case when v_status <> 'missed' then v_now end)
   where id = v_sub.id;
  return v_status;
end $$;

-- FR-D04: self-mark only on self-study / vocabulary tasks.
create or replace function public.self_mark(p_task uuid, p_note text default null) returns public.submission_status
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sub public.submissions;
  v_task public.tasks;
  v_status public.submission_status;
begin
  select * into v_task from public.tasks where id = p_task;
  if v_task.evidence_type is distinct from 'self_mark' then
    raise exception 'self-marking is not allowed for this task (BR-04)' using errcode = '42501';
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

-- FR-D06: optional one-tap reason for late/missed work.
create or replace function public.set_late_reason(p_task uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_sub public.submissions;
begin
  v_sub := app.my_submission(p_task);
  update public.submissions set late_reason = p_reason where id = v_sub.id and status in ('late', 'missed');
end $$;
