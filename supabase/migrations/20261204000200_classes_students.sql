-- Classes, students, enrolments, guardians, invitations, private notes, audit log (FR-B, FR-A01/A03, FR-K03).

create table public.classes (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants (id) on delete cascade,
  name         text not null check (length(name) between 1 and 120),
  band_min     numeric(2,1) check (band_min between 0 and 9 and band_min * 2 = trunc(band_min * 2)),
  band_max     numeric(2,1) check (band_max between 0 and 9 and band_max * 2 = trunc(band_max * 2)),
  term         text,
  schedule     jsonb not null default '[]'::jsonb, -- e.g. [{"isoDow":2,"start":"19:00","end":"21:00"}]
  starts_on    date,
  ends_on      date,
  lead_membership_id uuid references public.memberships (id) on delete set null,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (band_min is null or band_max is null or band_min <= band_max),
  check (starts_on is null or ends_on is null or starts_on <= ends_on),
  unique (tenant_id, id)
);
create index classes_tenant on public.classes (tenant_id) where archived_at is null;
create trigger classes_touch before update on public.classes for each row execute function app.touch_updated_at();

-- Teaching-assistant class scope (Q3).
create table public.membership_class_scopes (
  membership_id uuid not null references public.memberships (id) on delete cascade,
  class_id      uuid not null references public.classes (id) on delete cascade,
  primary key (membership_id, class_id)
);

create table public.students (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants (id) on delete cascade,
  user_id       uuid references auth.users (id) on delete set null, -- set when the invite is accepted
  full_name     text not null check (length(full_name) between 1 and 120),
  birth_year    int check (birth_year between 1900 and 2100),
  email         text,
  phone         text,
  -- BR-09: adults (18+) opt in to guardian reports; default off.
  adult_report_opt_in boolean not null default false,
  reminder_prefs jsonb not null default '{"morning": true, "evening": true, "channels": ["web_push"]}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, user_id)
);
create index students_user on public.students (user_id);
create trigger students_touch before update on public.students for each row execute function app.touch_updated_at();

create type public.enrollment_status as enum ('active', 'transferred', 'left');

create table public.enrollments (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  class_id    uuid not null,
  student_id  uuid not null,
  joined_on   date not null default current_date,
  left_on     date,
  status      public.enrollment_status not null default 'active',
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, class_id) references public.classes (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  check (left_on is null or left_on >= joined_on)
);
create unique index enrollments_one_active on public.enrollments (class_id, student_id) where status = 'active';
create index enrollments_student on public.enrollments (student_id);

create type public.channel as enum ('email', 'zalo', 'web_push', 'sms');

create table public.guardians (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants (id) on delete cascade,
  user_id           uuid references auth.users (id) on delete set null,
  full_name         text not null,
  email             text,
  phone             text,
  zalo_id           text,
  preferred_channel public.channel not null default 'email',
  created_at        timestamptz not null default now(),
  unique (tenant_id, id)
);

create table public.guardian_links (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  student_id    uuid not null,
  guardian_id   uuid not null,
  relationship  text,
  -- Consent record (FR-B03, Law 91/2025/QH15): who agreed, when, through which channel, to which text version.
  consent_at    timestamptz,
  consent_record jsonb,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade,
  foreign key (tenant_id, guardian_id) references public.guardians (tenant_id, id) on delete cascade,
  unique (student_id, guardian_id),
  unique (tenant_id, id)
);

-- At most 2 active guardians per student.
create or replace function app.guardian_links_limit() returns trigger language plpgsql as $$
begin
  if new.revoked_at is null and (
    select count(*) from public.guardian_links
    where student_id = new.student_id and revoked_at is null and id <> new.id
  ) >= 2 then
    raise exception 'a student can have at most 2 active guardians' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger guardian_links_limit before insert or update on public.guardian_links
  for each row execute function app.guardian_links_limit();

-- FR-A03: tokenized link. Only the SHA-256 hash is stored; the raw token (>=128 bit) is shown once.
create table public.guardian_access_tokens (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  guardian_link_id uuid not null,
  token_hash       bytea not null unique,
  expires_at       timestamptz not null default now() + interval '30 days',
  revoked_at       timestamptz,
  last_used_at     timestamptz,
  created_at       timestamptz not null default now(),
  foreign key (tenant_id, guardian_link_id) references public.guardian_links (tenant_id, id) on delete cascade
);

create type public.invite_kind as enum ('student', 'assistant', 'guardian');

create table public.invitations (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants (id) on delete cascade,
  kind          public.invite_kind not null,
  email         text,
  phone         text,
  student_id    uuid references public.students (id) on delete cascade,
  guardian_link_id uuid references public.guardian_links (id) on delete cascade,
  class_ids     uuid[] not null default '{}', -- for assistant scope
  token_hash    bytea not null unique,
  expires_at    timestamptz not null default now() + interval '7 days', -- FR-A01
  accepted_at   timestamptz,
  accepted_by   uuid references auth.users (id),
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  check (kind <> 'student' or student_id is not null),
  check (kind <> 'guardian' or guardian_link_id is not null)
);

-- FR-B05 private teacher notes: never visible to students/guardians or in reports.
create table public.teacher_notes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  student_id  uuid not null,
  author_id   uuid references auth.users (id),
  body        text not null,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, student_id) references public.students (tenant_id, id) on delete cascade
);

-- FR-K03 audit log: insert-only, kept >= 12 months.
create table public.audit_log (
  id          bigint generated always as identity primary key,
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  actor_id    uuid,
  action      text not null,
  entity      text not null,
  entity_id   uuid,
  before      jsonb,
  after       jsonb,
  at          timestamptz not null default now()
);
create index audit_log_tenant_at on public.audit_log (tenant_id, at desc);

create or replace function app.forbid_mutation() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function app.forbid_mutation();

-- Generic audit trigger for staff changes on student data.
create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log (tenant_id, actor_id, action, entity, entity_id, before, after)
  values (
    (v_row ->> 'tenant_id')::uuid, auth.uid(), lower(tg_op), tg_table_name, (v_row ->> 'id')::uuid,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end $$;

create trigger students_audit after insert or update or delete on public.students for each row execute function app.audit_row();
create trigger enrollments_audit after insert or update or delete on public.enrollments for each row execute function app.audit_row();
create trigger guardian_links_audit after insert or update or delete on public.guardian_links for each row execute function app.audit_row();

-- Class-aware permission check (TA scope).
create or replace function app.can_class(p_class uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.classes c
    join public.memberships m on m.tenant_id = c.tenant_id and m.user_id = auth.uid() and m.status = 'active'
    join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
    where c.id = p_class
      and (not m.class_scoped or exists (
        select 1 from public.membership_class_scopes s where s.membership_id = m.id and s.class_id = c.id))
  );
$$;

-- Can the caller (staff) reach this student through any class in scope, or tenant-wide?
create or replace function app.can_student(p_student uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
    from public.students s
    join public.memberships m on m.tenant_id = s.tenant_id and m.user_id = auth.uid() and m.status = 'active'
    join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
    where s.id = p_student
      and (not m.class_scoped or exists (
        select 1 from public.enrollments e
        join public.membership_class_scopes sc on sc.class_id = e.class_id and sc.membership_id = m.id
        where e.student_id = s.id))
  );
$$;

-- Student records linked to the signed-in user (a person can be a student in several tenants, R3).
create or replace function app.my_student_ids() returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id from public.students s where s.user_id = auth.uid();
$$;
