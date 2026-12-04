-- Reminders, alerts, weekly freeze and guardian reports, idempotent jobs (FR-G, FR-H; BR-08..BR-12; NFR-R02).

create type public.report_status as enum ('draft', 'held', 'approved', 'sent');
create type public.delivery_status as enum ('pending', 'sent', 'delivered', 'opened', 'failed');
create type public.alert_kind as enum ('consecutive_missed', 'low_completion');

-- Frozen figures per student × class × week (single source for reports, FR-H03).
create table public.weekly_snapshots (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  student_id    uuid not null,
  class_id      uuid not null,
  week_start    date not null check (extract(isodow from week_start) = 1),
  assigned      int not null,
  excused       int not null,
  completed     int not null,
  on_time       int not null,
  completion_pct int,  -- null when nothing assignable (all excused)
  on_time_pct    int,
  by_skill      jsonb not null default '{}'::jsonb, -- {"writing":{"done":1,"assigned":2},...}
  missed_task_ids uuid[] not null default '{}',
  frozen_at     timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  foreign key (tenant_id, class_id) references public.classes (tenant_id, id) on delete cascade,
  unique (student_id, class_id, week_start)
);

create table public.weekly_reports (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  student_id    uuid not null,
  week_start    date not null check (extract(isodow from week_start) = 1),
  data          jsonb not null,           -- rendered figures + 4-week trend, copied from snapshots
  body_text     text not null,            -- template-generated text (FR-H03)
  teacher_note  text check (length(teacher_note) <= 280),
  status        public.report_status not null default 'draft',
  reviewed_by   uuid references auth.users (id),
  sent_at       timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  unique (student_id, week_start),
  unique (tenant_id, id)
);

-- BR-12: sent reports are immutable.
create or replace function app.weekly_reports_immutable() returns trigger language plpgsql as $$
begin
  if old.status = 'sent' then
    raise exception 'sent weekly reports are immutable (BR-12)' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
create trigger weekly_reports_immutable before update or delete on public.weekly_reports
  for each row execute function app.weekly_reports_immutable();
create trigger weekly_reports_touch before update on public.weekly_reports for each row execute function app.touch_updated_at();

create table public.report_deliveries (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  report_id        uuid not null,
  guardian_link_id uuid references public.guardian_links (id) on delete set null, -- null = the student's own copy (FR-H06)
  channel          public.channel not null,
  status           public.delivery_status not null default 'pending',
  attempts         int not null default 0,
  last_error       text,
  next_attempt_at  timestamptz,
  sent_at          timestamptz,
  opened_at        timestamptz,
  created_at       timestamptz not null default now(),
  foreign key (tenant_id, report_id) references public.weekly_reports (tenant_id, id) on delete cascade,
  unique (report_id, guardian_link_id, channel)
);

-- Outbound notifications. dedupe_key makes every send idempotent; rows are counted for BR-08.
create table public.notifications (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants (id) on delete cascade,
  recipient_user uuid references auth.users (id) on delete cascade,
  student_id     uuid references public.students (id) on delete cascade,
  channel        public.channel not null,
  kind           text not null check (kind in ('reminder_morning', 'reminder_evening', 'graded', 'task_edited',
                                                'teacher_digest', 'report_review', 'report_failed', 'custom')),
  local_date     date not null,
  payload        jsonb not null default '{}'::jsonb, -- never contains scores (FR-G02)
  dedupe_key     text not null unique,
  status         public.delivery_status not null default 'pending',
  scheduled_for  timestamptz not null,
  sent_at        timestamptz,
  created_at     timestamptz not null default now()
);
create index notifications_student_day on public.notifications (student_id, local_date);

create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  keys        jsonb not null,
  created_at  timestamptz not null default now()
);

create table public.teacher_alerts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  student_id  uuid not null,
  class_id    uuid not null,
  kind        public.alert_kind not null,
  week_start  date not null,
  detail      jsonb not null default '{}'::jsonb,
  digested_at timestamptz,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  unique (student_id, kind, week_start) -- BR-11: max 1 per type per student per week
);

-- NFR-R02: a job's effect happens once per (job, run_key), e.g. ('freeze_week', '<tenant>:2026-12-07').
create table public.job_runs (
  id          bigint generated always as identity primary key,
  job         text not null,
  run_key     text not null,
  status      text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  attempts    int not null default 1,
  error       text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  unique (job, run_key)
);

-- BR-05/BR-10 freeze: mark missed and write snapshots for one tenant-week. Idempotent.
create or replace function app.freeze_week(p_tenant uuid, p_week_start date) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  update public.submissions s set status = 'missed'
  from public.tasks t join public.challenges c on c.id = t.challenge_id
  where s.task_id = t.id and c.tenant_id = p_tenant and c.week_start = p_week_start
    and s.status in ('not_started', 'in_progress');

  insert into public.weekly_snapshots (tenant_id, student_id, class_id, week_start, assigned, excused, completed, on_time,
                                       completion_pct, on_time_pct, by_skill, missed_task_ids)
  select p_tenant, x.student_id, x.class_id, p_week_start,
         x.assigned, x.excused, x.completed, x.on_time,
         case when x.assigned - x.excused > 0 then round(100.0 * x.completed / (x.assigned - x.excused))::int end,
         case when x.assigned - x.excused > 0 then round(100.0 * x.on_time / (x.assigned - x.excused))::int end,
         x.by_skill, x.missed
  from (
    select s.student_id, c.class_id,
           count(*)::int as assigned,
           count(*) filter (where s.status = 'excused')::int as excused,
           count(*) filter (where s.status in ('submitted', 'late', 'self_marked', 'graded'))::int as completed,
           count(*) filter (where s.status in ('submitted', 'late', 'self_marked', 'graded')
                              and s.evidence_at is not null and s.evidence_at <= t.due_at)::int as on_time,
           (select jsonb_object_agg(k.skill, jsonb_build_object('done', k.done, 'assigned', k.assigned))
              from (select t2.skill,
                           count(*) filter (where s2.status in ('submitted', 'late', 'self_marked', 'graded')) as done,
                           count(*) filter (where s2.status <> 'excused') as assigned
                    from public.submissions s2 join public.tasks t2 on t2.id = s2.task_id
                    where s2.student_id = s.student_id and t2.challenge_id = c.id
                    group by t2.skill) k) as by_skill,
           coalesce(array_agg(t.id) filter (where s.status = 'missed'), '{}') as missed
    from public.submissions s
    join public.tasks t on t.id = s.task_id
    join public.challenges c on c.id = t.challenge_id
    where c.tenant_id = p_tenant and c.week_start = p_week_start
    group by s.student_id, c.class_id, c.id
  ) x
  on conflict (student_id, class_id, week_start) do nothing;
  get diagnostics v_rows = row_count;

  update public.challenges set status = 'closed' where tenant_id = p_tenant and week_start = p_week_start;
  return v_rows;
end $$;
