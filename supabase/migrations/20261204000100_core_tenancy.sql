-- Core tenancy, identity and permission model (FR-A02, R3-ready).
-- Roles are sets of permissions stored as data; never hard-code role checks.

create schema if not exists app;

-- ---------------------------------------------------------------------------
-- Tenants
-- ---------------------------------------------------------------------------
create type public.tenant_kind as enum ('solo_teacher', 'centre');

create table public.tenants (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 200),
  kind        public.tenant_kind not null default 'solo_teacher',
  plan        text not null default 'r1',
  -- Every time rule lives here (NFR-M02). Defaults mirror domain/config.ts DEFAULT_TENANT_SETTINGS.
  settings    jsonb not null default '{
    "timezone": "Asia/Ho_Chi_Minh",
    "locale": "vi",
    "defaultDueTime": "23:59",
    "cutoff": {"isoDow": 7, "time": "12:00"},
    "reminderTimes": {"morning": "07:00", "evening": "20:00"},
    "maxRemindersPerDay": 2,
    "quietHours": {"start": "22:00", "end": "07:00"},
    "report": {"mode": "auto_send", "draftTime": "12:05", "reviewReminderTime": "18:00", "sendTime": "19:00"},
    "alerts": {"digestTime": "07:00", "consecutiveMissedDays": 2, "lowCompletion": {"isoDow": 4, "time": "23:59", "thresholdPct": 50}},
    "dailyLoadMinutes": {"min": 30, "max": 60},
    "minAudioSeconds": 30
  }'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text,
  phone       text,
  locale      text not null default 'vi',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create or replace function app.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.profiles (id, full_name, phone)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.phone
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

-- ---------------------------------------------------------------------------
-- Permission catalogue, roles, memberships
-- ---------------------------------------------------------------------------
create table public.permissions (
  key          text primary key,
  description  text not null
);

create table public.roles (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid references public.tenants (id) on delete cascade, -- NULL = system role
  key         text not null,
  name        text not null,
  created_at  timestamptz not null default now()
);
create unique index roles_system_key on public.roles (key) where tenant_id is null;
create unique index roles_tenant_key on public.roles (tenant_id, key) where tenant_id is not null;

create table public.role_permissions (
  role_id         uuid not null references public.roles (id) on delete cascade,
  permission_key  text not null references public.permissions (key) on delete cascade,
  primary key (role_id, permission_key)
);

create type public.membership_status as enum ('active', 'suspended', 'removed');

create table public.memberships (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role_id     uuid not null references public.roles (id),
  status      public.membership_status not null default 'active',
  -- When true the membership only reaches classes listed in membership_class_scopes (teaching assistants).
  class_scoped boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (tenant_id, user_id, role_id)
);
create index memberships_user on public.memberships (user_id) where status = 'active';

-- Permission catalogue. Mirrored by supabase/functions/_shared/domain/permissions.ts (test enforces).
insert into public.permissions (key, description) values
  ('tenant.manage',          'Edit tenant settings and members'),
  ('class.read',             'View classes, rosters and class dashboards'),
  ('class.write',            'Create and edit classes, enrolments'),
  ('class.delete',           'Archive or delete classes'),
  ('student.read',           'View student records and work'),
  ('student.write',          'Create and edit student records, import CSV'),
  ('guardian.contact.read',  'See guardian names and contact details'),
  ('guardian.write',         'Add guardians, record consent, issue/revoke links'),
  ('challenge.write',        'Author, publish and edit challenges and templates'),
  ('submission.grade',       'Grade W/S submissions, excuse tasks'),
  ('assessment.write',       'Enter baseline, mock and exam results'),
  ('report.review',          'Review, edit notes and hold weekly reports'),
  ('report.send',            'Send weekly reports'),
  ('note.private',           'Read/write private teacher notes'),
  ('alert.read',             'See teacher alerts and digest'),
  ('data.export',            'Export all tenant data'),
  ('data.delete',            'Delete a student and their files'),
  ('audit.read',             'Read the audit log'),
  ('centre.aggregate.read',  'Centre-wide aggregate dashboards (R3)'),
  ('self.work',              'Do and submit own tasks, see own progress'),
  ('self.report.read',       'Read own weekly reports');

insert into public.roles (key, name) values
  ('owner',          'Giáo viên (chủ tenant)'),
  ('assistant',      'Trợ giảng'),
  ('student',        'Học viên'),
  ('guardian',       'Người giám hộ'),
  ('centre_manager', 'Quản lý trung tâm');

-- Role → permission matrix (FR-A02). Keep in sync with domain/permissions.ts ROLE_PERMISSIONS.
insert into public.role_permissions (role_id, permission_key)
select r.id, p.perm from public.roles r
join (values
  ('owner', 'tenant.manage'), ('owner', 'class.read'), ('owner', 'class.write'), ('owner', 'class.delete'),
  ('owner', 'student.read'), ('owner', 'student.write'), ('owner', 'guardian.contact.read'), ('owner', 'guardian.write'),
  ('owner', 'challenge.write'), ('owner', 'submission.grade'), ('owner', 'assessment.write'),
  ('owner', 'report.review'), ('owner', 'report.send'), ('owner', 'note.private'), ('owner', 'alert.read'),
  ('owner', 'data.export'), ('owner', 'data.delete'), ('owner', 'audit.read'),
  ('assistant', 'class.read'), ('assistant', 'student.read'), ('assistant', 'challenge.write'),
  ('assistant', 'submission.grade'), ('assistant', 'assessment.write'), ('assistant', 'alert.read'),
  ('student', 'self.work'), ('student', 'self.report.read'),
  ('guardian', 'self.report.read'),
  ('centre_manager', 'class.read'), ('centre_manager', 'student.read'), ('centre_manager', 'alert.read'),
  ('centre_manager', 'centre.aggregate.read'), ('centre_manager', 'audit.read')
) as p(role_key, perm) on p.role_key = r.key and r.tenant_id is null;

-- ---------------------------------------------------------------------------
-- Permission helpers used by RLS policies
-- ---------------------------------------------------------------------------
create or replace function app.has_perm(p_tenant uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.memberships m
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.user_id = auth.uid()
      and m.tenant_id = p_tenant
      and m.status = 'active'
      and rp.permission_key = p_perm
  );
$$;

create or replace function app.is_member(p_tenant uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.tenant_id = p_tenant and m.status = 'active'
  );
$$;

-- updated_at helper
create or replace function app.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create trigger tenants_touch before update on public.tenants for each row execute function app.touch_updated_at();
create trigger profiles_touch before update on public.profiles for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Onboarding: the first sign-in of a teacher creates their tenant (R1 = solo teacher).
-- ---------------------------------------------------------------------------
create or replace function public.create_tenant(p_name text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid;
  v_owner_role uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.user_id = auth.uid() and r.key = 'owner' and m.status = 'active'
  ) then
    raise exception 'user already owns a tenant' using errcode = '23505';
  end if;
  insert into public.tenants (name) values (p_name) returning id into v_tenant;
  select id into v_owner_role from public.roles where key = 'owner' and tenant_id is null;
  insert into public.memberships (tenant_id, user_id, role_id) values (v_tenant, auth.uid(), v_owner_role);
  return v_tenant;
end $$;

-- Returns the caller's tenants with their role keys and flattened permissions (used by the web app).
create or replace function public.my_contexts()
returns table (tenant_id uuid, tenant_name text, role_key text, permissions text[], settings jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select t.id, t.name, r.key,
         array(select rp.permission_key from public.role_permissions rp where rp.role_id = r.id order by 1),
         t.settings
  from public.memberships m
  join public.tenants t on t.id = m.tenant_id
  join public.roles r on r.id = m.role_id
  where m.user_id = auth.uid() and m.status = 'active'
  order by t.created_at;
$$;
