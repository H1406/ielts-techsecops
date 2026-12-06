-- =============================================================================================
-- Audit item 7: arrays and JSON that held references or legal evidence without integrity.
--
-- PROBLEM → FIX
--   a. submission_versions.file_paths text[]: paths nobody checked (a student could submit a path in
--      another student's or tenant's folder) and no row per file, so FR-K02 deletion had to list Storage
--      folders to find files. → submission_files: one row per evidence file, path checked against the
--      submission's own folder <tenant>/<student>/<submission>/…, unique, filled by trigger (writers
--      unchanged). file_paths of a version can no longer be edited afterwards.
--   b. guardian_links.consent_at / consent_record held only the CURRENT consent; giving, re-giving and
--      revoking overwrote each other, so there was no proof of what was agreed when (Law 91/2025/QH15,
--      Decree 356/2025). → guardian_consent_events: append-only history written by trigger on every change;
--      a consent must now carry its record (at least 'via' and 'at').
--   c. invitations.class_ids uuid[] referenced classes without a foreign key (or tenant check).
--      → invitation_class_scopes junction table with composite FKs; existing arrays are copied; new
--      invitations must use the table (class_ids is deprecated and must stay empty).
--   d. materials.questions jsonb duplicated the task_questions model. → marked deprecated; R2 material
--      questions go to task_questions.
--   Not done here (needs application changes, listed as follow-up): one contact table per person instead
--   of e-mail/phone copies in auth.users, profiles, students and guardians.
-- =============================================================================================

-- a. Evidence files ---------------------------------------------------------------------------------
alter table public.submission_versions add constraint submission_versions_tenant_id_key unique (tenant_id, id);

create table public.submission_files (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  version_id  uuid not null,
  path        text not null unique,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, version_id) references public.submission_versions (tenant_id, id) on delete cascade
);
create index submission_files_version on public.submission_files (version_id);
alter table public.submission_files enable row level security;
create policy submission_files_staff on public.submission_files for select to authenticated
  using (app.can_class(app.submission_class((select v.submission_id from public.submission_versions v where v.id = version_id)), 'student.read'));
create policy submission_files_own on public.submission_files for select to authenticated
  using (app.submission_student((select v.submission_id from public.submission_versions v where v.id = version_id)) in (select app.my_student_ids()));

create or replace function app.submission_files_sync() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prefix text; v_path text;
begin
  if tg_op = 'UPDATE' then
    if new.file_paths is distinct from old.file_paths then
      perform app.raise_error('file.path_outside_folder', jsonb_build_object('version_id', old.id, 'reason', 'file_paths_are_immutable'));
    end if;
    return new;
  end if;
  select s.tenant_id || '/' || s.student_id || '/' || s.id || '/' into v_prefix from public.submissions s where s.id = new.submission_id;
  foreach v_path in array coalesce(new.file_paths, '{}') loop
    if v_path is null or left(v_path, length(v_prefix)) <> v_prefix or v_path like '%..%' then
      perform app.raise_error('file.path_outside_folder', jsonb_build_object('path', v_path, 'expected_prefix', v_prefix));
    end if;
    insert into public.submission_files (tenant_id, version_id, path) values (new.tenant_id, new.id, v_path)
    on conflict (path) do nothing; -- the same uploaded file may be resubmitted in a later version
  end loop;
  return new;
end $$;
create trigger submission_versions_files_ins after insert on public.submission_versions
  for each row execute function app.submission_files_sync();
create trigger submission_versions_files_upd before update of file_paths on public.submission_versions
  for each row execute function app.submission_files_sync();

insert into public.submission_files (tenant_id, version_id, path)
select v.tenant_id, v.id, p from public.submission_versions v cross join unnest(v.file_paths) p
on conflict (path) do nothing;

-- b. Consent history ---------------------------------------------------------------------------------
create table public.guardian_consent_events (
  id               bigint generated always as identity primary key,
  tenant_id        uuid not null,
  guardian_link_id uuid not null,
  student_id       uuid not null,
  event            text not null check (event in ('given', 'withdrawn', 'link_revoked', 'link_restored')),
  record           jsonb,
  actor_id         uuid,
  at               timestamptz not null default now(),
  foreign key (tenant_id, guardian_link_id) references public.guardian_links (tenant_id, id) on delete cascade
);
create index guardian_consent_events_link on public.guardian_consent_events (guardian_link_id, at);
alter table public.guardian_consent_events enable row level security;
create policy consent_events_read on public.guardian_consent_events for select to authenticated
  using (app.can_student(student_id, 'guardian.contact.read'));
-- Append-only; rows only disappear with a lawful erasure of the student (FR-K02 sets app.allow_redaction).
create or replace function app.consent_events_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.allow_redaction', true) = 'on' and current_user not in ('authenticated', 'anon') then
    return old;
  end if;
  perform app.raise_error('log.append_only', jsonb_build_object('table', tg_table_name));
  return null;
end $$;
create trigger guardian_consent_events_append_only before update or delete on public.guardian_consent_events
  for each row execute function app.consent_events_guard();

create or replace function app.guardian_consent_log() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.consent_at is not null and (tg_op = 'INSERT' or old.consent_at is null or new.consent_record is distinct from old.consent_record) then
    insert into public.guardian_consent_events (tenant_id, guardian_link_id, student_id, event, record, actor_id, at)
    values (new.tenant_id, new.id, new.student_id, 'given', new.consent_record, auth.uid(), new.consent_at);
  elsif tg_op = 'UPDATE' and new.consent_at is null and old.consent_at is not null then
    insert into public.guardian_consent_events (tenant_id, guardian_link_id, student_id, event, record, actor_id)
    values (new.tenant_id, new.id, new.student_id, 'withdrawn', old.consent_record, auth.uid());
  end if;
  if tg_op = 'UPDATE' and (new.revoked_at is null) <> (old.revoked_at is null) then
    insert into public.guardian_consent_events (tenant_id, guardian_link_id, student_id, event, actor_id)
    values (new.tenant_id, new.id, new.student_id, case when new.revoked_at is null then 'link_restored' else 'link_revoked' end, auth.uid());
  end if;
  return null;
end $$;
create trigger guardian_links_consent_log after insert or update of consent_at, consent_record, revoked_at on public.guardian_links
  for each row execute function app.guardian_consent_log();

insert into public.guardian_consent_events (tenant_id, guardian_link_id, student_id, event, record, at)
select tenant_id, id, student_id, 'given', consent_record, consent_at from public.guardian_links where consent_at is not null;

-- Who, how and when must be on record for every consent (both writers already send these keys).
alter table public.guardian_links add constraint guardian_links_consent_has_record
  check (consent_at is null or (consent_record ? 'via' and consent_record ? 'at')) not valid;

-- c. Invitation class scope ----------------------------------------------------------------------------
alter table public.invitations add constraint invitations_tenant_id_key unique (tenant_id, id);

create table public.invitation_class_scopes (
  tenant_id     uuid not null,
  invitation_id uuid not null,
  class_id      uuid not null,
  primary key (invitation_id, class_id),
  foreign key (tenant_id, invitation_id) references public.invitations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, class_id) references public.classes (tenant_id, id) on delete cascade
);
alter table public.invitation_class_scopes enable row level security;
create policy invitation_scopes_manage on public.invitation_class_scopes for all to authenticated
  using (app.has_perm(tenant_id, 'tenant.manage')) with check (app.has_perm(tenant_id, 'tenant.manage'));

insert into public.invitation_class_scopes (tenant_id, invitation_id, class_id)
select i.tenant_id, i.id, c.id
  from public.invitations i cross join unnest(i.class_ids) x(class_id)
  join public.classes c on c.id = x.class_id and c.tenant_id = i.tenant_id
on conflict do nothing;

comment on column public.invitations.class_ids is 'DEPRECATED: use invitation_class_scopes. Must stay empty for new rows.';
alter table public.invitations add constraint invitations_class_ids_deprecated check (cardinality(class_ids) = 0) not valid;

-- d. One question model ---------------------------------------------------------------------------------
comment on column public.materials.questions is 'DEPRECATED: questions live in task_questions (FR-HW / FR-E02). Do not write.';
