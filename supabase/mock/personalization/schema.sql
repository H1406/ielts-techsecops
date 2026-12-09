-- PROPOSED personalization tables (not a migration yet). Created by the mock seed so the eval harness has
-- somewhere to read skill tags and difficulty variants from. Review it; once accepted, copy it into
-- supabase/migrations/ as one timestamped file and delete this note.
--
-- Plan it follows ("Plan personalized learning paths for each student"): an entrance exam as baseline,
-- skill tags on questions and tasks, a per-student skill map updated after each piece of work, and three shared
-- difficulty levels per exercise (easier / standard / harder) that the teacher assigns.
--
-- Access: RLS on, no policies, nothing granted to anon / authenticated, so only the service role and SQL
-- connections read it. Staff policies (has_perm / can_class) come with the real migration.
-- Idempotent: safe to run again.

create schema if not exists personalization;
grant usage on schema personalization to service_role;

-- Catalogue of fine-grained skill tags. `skill` ties a tag to the IELTS skill (public.skill) it rolls up to.
create table if not exists personalization.skill_tags (
  key         text primary key check (key ~ '^[a-z]+\.[A-Za-z_]+$'),
  skill       public.skill not null,
  label_en    text not null,
  label_vi    text not null
);

-- Which skills a quiz question measures (weights sum to 1 per question).
create table if not exists personalization.question_tags (
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  question_id uuid not null references public.task_questions (id) on delete cascade,
  tag         text not null references personalization.skill_tags (key),
  weight      numeric(3, 2) not null default 1 check (weight > 0 and weight <= 1),
  primary key (question_id, tag)
);

-- Which skills a whole task targets (W/S tasks: the grading criteria; quizzes: the tags of their questions).
create table if not exists personalization.task_tags (
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  task_id     uuid not null references public.tasks (id) on delete cascade,
  tag         text not null references personalization.skill_tags (key),
  primary key (task_id, tag)
);

-- Entrance exam parts (the diagnostic tasks of the first week). The resulting bands are the
-- public.assessments row with kind = 'baseline'.
create table if not exists personalization.entrance_exam_tasks (
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  task_id     uuid primary key references public.tasks (id) on delete cascade,
  part        text not null check (part in ('reading', 'listening', 'language', 'writing', 'speaking'))
);

-- One exercise in up to three shared difficulty levels; each level is an ordinary public.tasks row, so every
-- business rule (BR-01..BR-05) and report applies to it unchanged.
create table if not exists personalization.variant_groups (
  id          uuid primary key,
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  class_id    uuid not null references public.classes (id) on delete cascade,
  week_start  date not null,
  skill       public.skill not null,
  title       text not null
);

create table if not exists personalization.task_variants (
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  task_id     uuid primary key references public.tasks (id) on delete cascade,
  group_id    uuid not null references personalization.variant_groups (id) on delete cascade,
  level       text not null check (level in ('easier', 'standard', 'harder')),
  unique (group_id, level)
);

-- Which level each student got. decided_by: 'teacher' (approved by hand), 'rule' (fixed rule), 'framework'
-- (proposed by the personalization framework and approved by the teacher).
create table if not exists personalization.variant_assignments (
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  group_id    uuid not null references personalization.variant_groups (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  task_id     uuid not null references public.tasks (id) on delete cascade,
  level       text not null check (level in ('easier', 'standard', 'harder')),
  decided_by  text not null check (decided_by in ('teacher', 'rule', 'framework')),
  reason      text,
  assigned_at timestamptz not null,
  primary key (group_id, student_id)
);

-- The per-student skill map the framework maintains. Empty after seeding: this is the framework's output.
create table if not exists personalization.skill_map (
  tenant_id      uuid not null references public.tenants (id) on delete cascade,
  student_id     uuid not null references public.students (id) on delete cascade,
  tag            text not null references personalization.skill_tags (key),
  as_of          timestamptz not null,
  mastery        numeric(4, 3) check (mastery between 0 and 1),
  evidence_count int not null default 0,
  source         text not null,
  primary key (student_id, tag, as_of, source)
);

do $$
declare t text;
begin
  foreach t in array array['skill_tags', 'question_tags', 'task_tags', 'entrance_exam_tasks', 'variant_groups',
                           'task_variants', 'variant_assignments', 'skill_map'] loop
    execute format('alter table personalization.%I enable row level security', t);
    execute format('revoke all on personalization.%I from public', t);
    execute format('grant select, insert, update, delete on personalization.%I to service_role', t);
  end loop;
end $$;
