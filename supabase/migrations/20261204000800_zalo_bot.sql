-- Zalo Bot channel (Q2: reports go to parents through Zalo, both class groups and 1:1 chats).
-- FR-G01 (reminders), FR-H05 (delivery, retries, tracking), FR-B03 / BR-09 (consent), NFR-R02 (idempotent).
-- Linking: a teacher creates a one-time code (hash stored); the parent sends it to the bot in a private
-- chat, or @mentions the bot with a class code inside the class group. The bot then knows the chat id.

create type public.zalo_chat_kind as enum ('private', 'group');
create type public.zalo_target_kind as enum ('guardian', 'student', 'class_group');

-- One-time link codes. Only the SHA-256 of the code is stored.
create table public.zalo_link_codes (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants (id) on delete cascade,
  target_kind      public.zalo_target_kind not null,
  guardian_link_id uuid references public.guardian_links (id) on delete cascade,
  student_id       uuid references public.students (id) on delete cascade,
  class_id         uuid references public.classes (id) on delete cascade,
  code_hash        bytea not null unique check (length(code_hash) = 32),
  expires_at       timestamptz not null default now() + interval '72 hours',
  used_at          timestamptz,
  revoked_at       timestamptz,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  check ((target_kind = 'guardian') = (guardian_link_id is not null)),
  check ((target_kind = 'student') = (student_id is not null)),
  check ((target_kind = 'class_group') = (class_id is not null))
);
alter table public.zalo_link_codes enable row level security; -- no policies: RPC / service role only

-- A Zalo conversation bound to one target. A private chat may serve several targets (a parent of two
-- siblings has two rows with the same chat_id); a class may have several groups.
create table public.zalo_chats (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants (id) on delete cascade,
  chat_id          text not null,
  chat_kind        public.zalo_chat_kind not null,
  display_name     text,                      -- Zalo display name of the person who linked (contact data)
  zalo_user_id     text,
  target_kind      public.zalo_target_kind not null,
  guardian_link_id uuid references public.guardian_links (id) on delete cascade,
  student_id       uuid references public.students (id) on delete cascade,
  class_id         uuid references public.classes (id) on delete cascade,
  link_code_id     uuid references public.zalo_link_codes (id) on delete set null,
  linked_at        timestamptz not null default now(),
  unlinked_at      timestamptz,
  last_inbound_at  timestamptz,
  check ((target_kind = 'guardian') = (guardian_link_id is not null)),
  check ((target_kind = 'student') = (student_id is not null)),
  check ((target_kind = 'class_group') = (class_id is not null)),
  -- Privacy: personal targets only in private chats, class targets only in groups.
  check ((target_kind = 'class_group') = (chat_kind = 'group'))
);
alter table public.zalo_chats enable row level security;
create unique index zalo_chats_active_target
  on public.zalo_chats (target_kind, coalesce(guardian_link_id, student_id, class_id), chat_id) where unlinked_at is null;
create index zalo_chats_chat on public.zalo_chats (chat_id) where unlinked_at is null;
create index zalo_chats_tenant on public.zalo_chats (tenant_id);
create trigger zalo_chats_audit after insert or update or delete on public.zalo_chats
  for each row execute function app.audit_row();

-- Inbound de-duplication: Zalo may deliver the same webhook more than once. No message text is stored.
create table public.zalo_inbound_events (
  message_id  text primary key,
  chat_id     text not null,
  received_at timestamptz not null default now()
);
alter table public.zalo_inbound_events enable row level security;

-- Student's own copy (guardian_link_id null): the existing unique key treats nulls as distinct.
create unique index report_deliveries_own_copy on public.report_deliveries (report_id, channel) where guardian_link_id is null;

-- Outbound queue. dedupe_key makes enqueueing idempotent; the dispatcher leases rows (locked_until).
create table public.zalo_outbox (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants (id) on delete cascade,
  zalo_chat_id         uuid not null references public.zalo_chats (id) on delete cascade,
  kind                 text not null check (kind in ('report_guardian', 'report_student', 'reminder_student',
                                                     'reminder_group', 'reports_ready_group')),
  body                 text not null,          -- rendered text; never scores for reminders (FR-G02)
  link_kind            text check (link_kind in ('guardian_token', 'app')),
  guardian_link_id     uuid references public.guardian_links (id) on delete cascade,
  report_delivery_id   uuid references public.report_deliveries (id) on delete set null,
  dedupe_key           text not null unique,
  status               text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  attempts             int not null default 0,
  next_attempt_at      timestamptz not null default now(),
  locked_until         timestamptz,
  last_error           text,
  provider_message_ids text[] not null default '{}',
  sent_at              timestamptz,
  created_at           timestamptz not null default now(),
  check (link_kind <> 'guardian_token' or guardian_link_id is not null)
);
alter table public.zalo_outbox enable row level security;
create index zalo_outbox_due on public.zalo_outbox (next_attempt_at) where status in ('pending', 'sending');

-- ---------------------------------------------------------------------------------------------
-- RLS: staff read through permissions; assistants never see guardian chats (no guardian.contact.read).
-- Writes happen only through the RPCs below.
-- ---------------------------------------------------------------------------------------------
create policy zalo_chats_staff on public.zalo_chats for select to authenticated using (
  (target_kind = 'class_group' and app.can_class(class_id, 'class.read'))
  or (target_kind = 'guardian' and app.has_perm(tenant_id, 'guardian.contact.read'))
  or (target_kind = 'student' and app.can_student(student_id, 'student.read'))
);
create policy zalo_outbox_staff on public.zalo_outbox for select to authenticated using (app.has_perm(tenant_id, 'report.review'));

-- ---------------------------------------------------------------------------------------------
-- Staff RPCs (authenticated; permissions checked inside).
-- ---------------------------------------------------------------------------------------------

-- Resolve a target's tenant and check the caller may manage it.
create or replace function app.zalo_target_tenant(p_kind public.zalo_target_kind, p_target uuid) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid;
begin
  if p_kind = 'guardian' then
    select tenant_id into v_tenant from public.guardian_links where id = p_target and revoked_at is null;
    if v_tenant is null or not app.has_perm(v_tenant, 'guardian.write') then v_tenant := null; end if;
  elsif p_kind = 'student' then
    select tenant_id into v_tenant from public.students where id = p_target;
    if v_tenant is null or not app.can_student(p_target, 'student.write') then v_tenant := null; end if;
  else
    select tenant_id into v_tenant from public.classes where id = p_target and archived_at is null;
    if v_tenant is null or not app.can_class(p_target, 'class.write') then v_tenant := null; end if;
  end if;
  return v_tenant;
end $$;

-- Create a link code. The raw code is generated by the API (≥ 49 bits) and only its hash is passed in.
-- Earlier unused codes for the same target are revoked.
create or replace function public.zalo_create_link_code(p_target_kind public.zalo_target_kind, p_target_id uuid, p_code_sha256 bytea)
returns table (id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid;
begin
  v_tenant := app.zalo_target_tenant(p_target_kind, p_target_id);
  if v_tenant is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(p_code_sha256) <> 32 then raise exception 'expected a sha-256 digest' using errcode = '22023'; end if;

  update public.zalo_link_codes c set revoked_at = now()
   where c.used_at is null and c.revoked_at is null and c.target_kind = p_target_kind
     and coalesce(c.guardian_link_id, c.student_id, c.class_id) = p_target_id;

  return query
  insert into public.zalo_link_codes (tenant_id, target_kind, guardian_link_id, student_id, class_id, code_hash, created_by)
  values (v_tenant, p_target_kind,
          case when p_target_kind = 'guardian' then p_target_id end,
          case when p_target_kind = 'student' then p_target_id end,
          case when p_target_kind = 'class_group' then p_target_id end,
          p_code_sha256, auth.uid())
  returning zalo_link_codes.id, zalo_link_codes.expires_at;
end $$;

-- Unlink a chat from the dashboard; pending messages to it are cancelled.
create or replace function public.zalo_unlink_chat(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_chat public.zalo_chats;
begin
  select * into v_chat from public.zalo_chats where id = p_id;
  if not found or app.zalo_target_tenant(v_chat.target_kind, coalesce(v_chat.guardian_link_id, v_chat.student_id, v_chat.class_id)) is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.zalo_chats set unlinked_at = now() where id = p_id and unlinked_at is null;
  update public.zalo_outbox set status = 'cancelled', locked_until = null
   where zalo_chat_id = p_id and status in ('pending', 'sending');
end $$;

-- Retry a failed report delivery now (FR-H05: teacher was told it failed).
create or replace function public.zalo_retry_delivery(p_delivery uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_rows int;
begin
  select tenant_id into v_tenant from public.report_deliveries where id = p_delivery;
  if v_tenant is null or not app.has_perm(v_tenant, 'report.send') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.zalo_outbox o set status = 'pending', attempts = 0, next_attempt_at = now(), locked_until = null, last_error = null
   from public.zalo_chats ch
   where o.report_delivery_id = p_delivery and o.status = 'failed' and ch.id = o.zalo_chat_id and ch.unlinked_at is null;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    update public.report_deliveries set status = 'pending', attempts = 0, last_error = null, next_attempt_at = now() where id = p_delivery;
  end if;
  return v_rows;
end $$;

-- Permission probe for the API (wraps app.has_perm for the caller).
create or replace function public.my_has_perm(p_tenant uuid, p_perm text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select app.has_perm(p_tenant, p_perm);
$$;

-- ---------------------------------------------------------------------------------------------
-- Service-role RPCs used by the webhook and the dispatcher.
-- ---------------------------------------------------------------------------------------------

-- Redeem a code from a chat. Returns jsonb { status, ... }; status ∈ invalid | needs_group | needs_private | linked.
-- A code used in the wrong kind of chat is NOT consumed, so the parent can retry in the right place.
create or replace function public.zalo_redeem_link_code(p_code_sha256 bytea, p_chat_id text, p_chat_kind public.zalo_chat_kind,
                                                        p_display_name text, p_zalo_user_id text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_code public.zalo_link_codes; v_chat_row uuid; v_label text; v_needs_consent boolean := false;
begin
  select * into v_code from public.zalo_link_codes where code_hash = p_code_sha256 for update;
  if not found or v_code.used_at is not null or v_code.revoked_at is not null or v_code.expires_at <= now() then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_code.target_kind = 'class_group' and p_chat_kind <> 'group' then return jsonb_build_object('status', 'needs_group'); end if;
  if v_code.target_kind <> 'class_group' and p_chat_kind <> 'private' then return jsonb_build_object('status', 'needs_private'); end if;

  update public.zalo_link_codes set used_at = now() where id = v_code.id;

  -- One active private chat per person target: a new phone replaces the old link.
  if v_code.target_kind <> 'class_group' then
    update public.zalo_chats set unlinked_at = now()
     where unlinked_at is null and target_kind = v_code.target_kind
       and coalesce(guardian_link_id, student_id) = coalesce(v_code.guardian_link_id, v_code.student_id)
       and chat_id <> p_chat_id;
  end if;

  select id into v_chat_row from public.zalo_chats
   where unlinked_at is null and target_kind = v_code.target_kind and chat_id = p_chat_id
     and coalesce(guardian_link_id, student_id, class_id) = coalesce(v_code.guardian_link_id, v_code.student_id, v_code.class_id);
  if v_chat_row is null then
    insert into public.zalo_chats (tenant_id, chat_id, chat_kind, display_name, zalo_user_id, target_kind,
                                   guardian_link_id, student_id, class_id, link_code_id)
    values (v_code.tenant_id, p_chat_id, p_chat_kind, left(p_display_name, 120), p_zalo_user_id, v_code.target_kind,
            v_code.guardian_link_id, v_code.student_id, v_code.class_id, v_code.id)
    returning id into v_chat_row;
  else
    update public.zalo_chats set display_name = left(p_display_name, 120), zalo_user_id = p_zalo_user_id where id = v_chat_row;
  end if;

  if v_code.target_kind = 'guardian' then
    select s.full_name, gl.consent_at is null into v_label, v_needs_consent
      from public.guardian_links gl join public.students s on s.id = gl.student_id where gl.id = v_code.guardian_link_id;
    update public.guardians g set zalo_id = p_zalo_user_id, preferred_channel = 'zalo'
      from public.guardian_links gl where gl.id = v_code.guardian_link_id and g.id = gl.guardian_id;
  elsif v_code.target_kind = 'student' then
    select full_name into v_label from public.students where id = v_code.student_id;
  else
    select name into v_label from public.classes where id = v_code.class_id;
  end if;

  return jsonb_build_object('status', 'linked', 'target_kind', v_code.target_kind, 'tenant_id', v_code.tenant_id,
                            'zalo_chat_id', v_chat_row, 'label', v_label, 'needs_consent', v_needs_consent);
end $$;

-- FR-B03 / Law 91/2025/QH15: record consent given in the private chat (who, when, what text, which channel).
create or replace function public.zalo_record_consent(p_chat_id text, p_zalo_user_id text, p_display_name text, p_text_version text)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  update public.guardian_links gl set consent_at = now(),
         consent_record = jsonb_build_object('via', 'zalo_bot', 'zalo_user_id', p_zalo_user_id,
                                             'display_name', left(p_display_name, 120),
                                             'text_version', p_text_version, 'at', now())
    from public.zalo_chats ch
   where ch.chat_id = p_chat_id and ch.chat_kind = 'private' and ch.unlinked_at is null
     and ch.target_kind = 'guardian' and ch.guardian_link_id = gl.id
     and gl.consent_at is null and gl.revoked_at is null;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- /stop from the chat itself: unlink every target of this chat and cancel pending messages.
create or replace function public.zalo_unlink_by_chat(p_chat_id text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  update public.zalo_outbox o set status = 'cancelled', locked_until = null
    from public.zalo_chats ch
   where ch.id = o.zalo_chat_id and ch.chat_id = p_chat_id and o.status in ('pending', 'sending');
  update public.zalo_chats set unlinked_at = now() where chat_id = p_chat_id and unlinked_at is null;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- Record inbound message once (webhook idempotency). Returns false for a duplicate delivery.
create or replace function public.zalo_inbound_once(p_message_id text, p_chat_id text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.zalo_inbound_events (message_id, chat_id) values (p_message_id, p_chat_id);
  update public.zalo_chats set last_inbound_at = now() where chat_id = p_chat_id and unlinked_at is null;
  return true;
exception when unique_violation then
  return false;
end $$;

-- Lease due outbox rows (pending and due, or a lease that expired after a crash) with chat + tenant data.
create or replace function public.zalo_claim_outbox(p_limit int default 50, p_lease_seconds int default 120)
returns table (id uuid, tenant_id uuid, kind text, body text, link_kind text, guardian_link_id uuid,
               report_delivery_id uuid, attempts int, chat_id text, chat_kind public.zalo_chat_kind,
               chat_active boolean, settings jsonb)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
  with due as (
    select o.id from public.zalo_outbox o
     where (o.status = 'pending' and o.next_attempt_at <= now())
        or (o.status = 'sending' and o.locked_until < now())
     order by o.next_attempt_at
     limit greatest(1, least(p_limit, 500))
     for update skip locked
  ), leased as (
    update public.zalo_outbox o set status = 'sending', locked_until = now() + make_interval(secs => p_lease_seconds)
      from due where o.id = due.id
    returning o.*
  )
  select l.id, l.tenant_id, l.kind, l.body, l.link_kind, l.guardian_link_id, l.report_delivery_id, l.attempts,
         ch.chat_id, ch.chat_kind, ch.unlinked_at is null, t.settings
    from leased l
    join public.zalo_chats ch on ch.id = l.zalo_chat_id
    join public.tenants t on t.id = l.tenant_id;
end $$;

-- Record the outcome of one attempt. p_outcome ∈ sent | retry | failed | deferred | cancelled.
-- 'deferred' (quiet hours) does not count as an attempt. A final failure of a report tells the teacher.
create or replace function public.zalo_outbox_result(p_id uuid, p_outcome text, p_message_ids text[] default '{}',
                                                     p_error text default null, p_next_at timestamptz default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_o public.zalo_outbox;
begin
  select * into v_o from public.zalo_outbox where id = p_id for update;
  if not found then return; end if;

  if p_outcome = 'sent' then
    update public.zalo_outbox set status = 'sent', attempts = attempts + 1, sent_at = now(), locked_until = null,
           provider_message_ids = p_message_ids, last_error = null where id = p_id;
    update public.report_deliveries set status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = null, next_attempt_at = null
     where id = v_o.report_delivery_id and status in ('pending', 'failed');
  elsif p_outcome = 'retry' then
    update public.zalo_outbox set status = 'pending', attempts = attempts + 1, next_attempt_at = p_next_at, locked_until = null,
           last_error = left(p_error, 500) where id = p_id;
    update public.report_deliveries set attempts = attempts + 1, last_error = left(p_error, 500), next_attempt_at = p_next_at
     where id = v_o.report_delivery_id;
  elsif p_outcome = 'deferred' then
    update public.zalo_outbox set status = 'pending', next_attempt_at = p_next_at, locked_until = null where id = p_id;
  elsif p_outcome in ('failed', 'cancelled') then
    update public.zalo_outbox set status = p_outcome, attempts = attempts + (p_outcome = 'failed')::int, locked_until = null,
           last_error = left(p_error, 500) where id = p_id;
    update public.report_deliveries set status = 'failed', attempts = attempts + (p_outcome = 'failed')::int,
           last_error = left(p_error, 500), next_attempt_at = null
     where id = v_o.report_delivery_id;
    if v_o.report_delivery_id is not null then
      -- FR-H05: after the retries, tell the teacher (owners and anyone with report.send).
      insert into public.notifications (tenant_id, recipient_user, channel, kind, local_date, payload, dedupe_key, scheduled_for)
      select v_o.tenant_id, m.user_id, 'web_push', 'report_failed', current_date,
             jsonb_build_object('report_delivery_id', v_o.report_delivery_id, 'channel', 'zalo'),
             'report_failed:' || v_o.report_delivery_id || ':' || m.user_id, now()
        from public.memberships m
        join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = 'report.send'
       where m.tenant_id = v_o.tenant_id and m.status = 'active'
      on conflict (dedupe_key) do nothing;
    end if;
  else
    raise exception 'unknown outcome %', p_outcome using errcode = '22023';
  end if;
end $$;

-- Weekly report recipients reachable on Zalo for one tenant-week (BR-09 decided in TypeScript).
create or replace function public.zalo_report_candidates(p_tenant uuid, p_week_start date)
returns table (report_id uuid, report_status public.report_status, student_id uuid, birth_year int, adult_opt_in boolean,
               recipient text, guardian_link_id uuid, consent_at timestamptz, link_revoked boolean,
               zalo_chat_id uuid, data jsonb, teacher_note text)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.id, r.status, s.id, s.birth_year, s.adult_report_opt_in, 'guardian', gl.id, gl.consent_at, gl.revoked_at is not null,
         ch.id, r.data, r.teacher_note
    from public.weekly_reports r
    join public.students s on s.id = r.student_id
    join public.guardian_links gl on gl.student_id = s.id
    join public.zalo_chats ch on ch.guardian_link_id = gl.id and ch.target_kind = 'guardian' and ch.unlinked_at is null
   where r.tenant_id = p_tenant and r.week_start = p_week_start
  union all
  select r.id, r.status, s.id, s.birth_year, s.adult_report_opt_in, 'student', null, null, false,
         ch.id, r.data, r.teacher_note
    from public.weekly_reports r
    join public.students s on s.id = r.student_id
    join public.zalo_chats ch on ch.student_id = s.id and ch.target_kind = 'student' and ch.unlinked_at is null
   where r.tenant_id = p_tenant and r.week_start = p_week_start;
$$;

-- Class groups that should get the "reports sent" notice for a week (classes with a snapshot that week).
create or replace function public.zalo_report_groups(p_tenant uuid, p_week_start date)
returns table (zalo_chat_id uuid, class_id uuid, class_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select ch.id, c.id, c.name
    from public.zalo_chats ch
    join public.classes c on c.id = ch.class_id
   where ch.tenant_id = p_tenant and ch.target_kind = 'class_group' and ch.unlinked_at is null and c.archived_at is null
     and exists (select 1 from public.weekly_snapshots ws where ws.class_id = c.id and ws.week_start = p_week_start);
$$;

-- Enqueue one report message (+ its report_deliveries row). Idempotent through both unique keys.
create or replace function public.zalo_enqueue_report(p_tenant uuid, p_report uuid, p_guardian_link uuid, p_zalo_chat uuid,
                                                      p_kind text, p_body text, p_link_kind text, p_dedupe text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_delivery uuid; v_rows int;
begin
  if p_guardian_link is null then
    insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel, next_attempt_at)
    values (p_tenant, p_report, null, 'zalo', now())
    on conflict (report_id, channel) where guardian_link_id is null do nothing;
    select id into v_delivery from public.report_deliveries where report_id = p_report and guardian_link_id is null and channel = 'zalo';
  else
    insert into public.report_deliveries (tenant_id, report_id, guardian_link_id, channel, next_attempt_at)
    values (p_tenant, p_report, p_guardian_link, 'zalo', now())
    on conflict (report_id, guardian_link_id, channel) do nothing;
    select id into v_delivery from public.report_deliveries where report_id = p_report and guardian_link_id = p_guardian_link and channel = 'zalo';
  end if;
  insert into public.zalo_outbox (tenant_id, zalo_chat_id, kind, body, link_kind, guardian_link_id, report_delivery_id, dedupe_key)
  values (p_tenant, p_zalo_chat, p_kind, p_body, p_link_kind, p_guardian_link, v_delivery, p_dedupe)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

-- Reminder context per student reachable on Zalo for a local date (BR-08 decided in TypeScript).
create or replace function public.zalo_student_reminder_candidates(p_tenant uuid, p_local_date date)
returns table (student_id uuid, zalo_chat_id uuid, reminder_prefs jsonb, enrolled_active boolean, sent_today int, tasks jsonb)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, ch.id, s.reminder_prefs,
         exists (select 1 from public.enrollments e where e.student_id = s.id and e.status = 'active'
                   and (e.left_on is null or e.left_on > p_local_date)),
         (select count(*)::int from public.notifications n
           where n.student_id = s.id and n.local_date = p_local_date and n.kind in ('reminder_morning', 'reminder_evening')),
         coalesce((select jsonb_agg(jsonb_build_object('title', t.title, 'due_at', t.due_at,
                                    'open', sub.status not in ('submitted', 'late', 'self_marked', 'graded', 'excused'))
                                    order by t.due_at, t.position)
                     from public.submissions sub
                     join public.tasks t on t.id = sub.task_id
                    where sub.student_id = s.id and t.task_date = p_local_date and t.released_at is not null), '[]'::jsonb)
    from public.students s
    join public.zalo_chats ch on ch.student_id = s.id and ch.target_kind = 'student' and ch.unlinked_at is null
   where s.tenant_id = p_tenant;
$$;

-- Reminder context per class group: today's released task titles + how many submissions are still open.
create or replace function public.zalo_group_reminder_candidates(p_tenant uuid, p_local_date date)
returns table (zalo_chat_id uuid, class_id uuid, class_name text, tasks jsonb, open_count int)
language sql stable security definer set search_path = public, pg_temp as $$
  select ch.id, c.id, c.name,
         coalesce((select jsonb_agg(jsonb_build_object('title', t.title, 'due_at', t.due_at) order by t.due_at, t.position)
                     from public.tasks t join public.challenges cg on cg.id = t.challenge_id
                    where cg.class_id = c.id and t.task_date = p_local_date and t.released_at is not null), '[]'::jsonb),
         (select count(*)::int from public.submissions sub
            join public.tasks t on t.id = sub.task_id join public.challenges cg on cg.id = t.challenge_id
           where cg.class_id = c.id and t.task_date = p_local_date
             and sub.status in ('not_started', 'in_progress'))
    from public.zalo_chats ch
    join public.classes c on c.id = ch.class_id
   where ch.tenant_id = p_tenant and ch.target_kind = 'class_group' and ch.unlinked_at is null and c.archived_at is null;
$$;

-- Enqueue a reminder. Student reminders also write the canonical BR-08 notification row (counted for the
-- 2/day cap across channels); if that row already exists, nothing is enqueued.
create or replace function public.zalo_enqueue_reminder(p_tenant uuid, p_zalo_chat uuid, p_kind text, p_body text, p_dedupe text,
                                                        p_student uuid default null, p_notification_kind text default null,
                                                        p_local_date date default null, p_notification_key text default null)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  if p_student is not null then
    insert into public.notifications (tenant_id, student_id, channel, kind, local_date, payload, dedupe_key, status, scheduled_for)
    values (p_tenant, p_student, 'zalo', p_notification_kind, p_local_date, '{}'::jsonb, p_notification_key, 'pending', now())
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then return false; end if;
  end if;
  insert into public.zalo_outbox (tenant_id, zalo_chat_id, kind, body, link_kind, dedupe_key)
  values (p_tenant, p_zalo_chat, p_kind, p_body, null, p_dedupe)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

-- Issue a guardian access token from the service role (dispatcher). Raw token never reaches the DB.
create or replace function public.zalo_issue_guardian_token(p_guardian_link uuid, p_token_sha256 bytea) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if length(p_token_sha256) <> 32 then raise exception 'expected a sha-256 digest' using errcode = '22023'; end if;
  insert into public.guardian_access_tokens (tenant_id, guardian_link_id, token_hash)
  select tenant_id, id, p_token_sha256 from public.guardian_links where id = p_guardian_link and revoked_at is null
  returning id into v_id;
  return v_id;
end $$;

-- Privileges.
revoke all on function app.zalo_target_tenant(public.zalo_target_kind, uuid) from public, anon;
grant execute on function app.zalo_target_tenant(public.zalo_target_kind, uuid) to authenticated;

revoke all on function public.zalo_create_link_code(public.zalo_target_kind, uuid, bytea), public.zalo_unlink_chat(uuid),
  public.zalo_retry_delivery(uuid), public.my_has_perm(uuid, text) from public, anon;
grant execute on function public.zalo_create_link_code(public.zalo_target_kind, uuid, bytea), public.zalo_unlink_chat(uuid),
  public.zalo_retry_delivery(uuid), public.my_has_perm(uuid, text) to authenticated;

revoke all on function
  public.zalo_redeem_link_code(bytea, text, public.zalo_chat_kind, text, text),
  public.zalo_record_consent(text, text, text, text),
  public.zalo_unlink_by_chat(text),
  public.zalo_inbound_once(text, text),
  public.zalo_claim_outbox(int, int),
  public.zalo_outbox_result(uuid, text, text[], text, timestamptz),
  public.zalo_report_candidates(uuid, date),
  public.zalo_report_groups(uuid, date),
  public.zalo_enqueue_report(uuid, uuid, uuid, uuid, text, text, text, text),
  public.zalo_student_reminder_candidates(uuid, date),
  public.zalo_group_reminder_candidates(uuid, date),
  public.zalo_enqueue_reminder(uuid, uuid, text, text, text, uuid, text, date, text),
  public.zalo_issue_guardian_token(uuid, bytea)
from public, anon, authenticated;
grant execute on function
  public.zalo_redeem_link_code(bytea, text, public.zalo_chat_kind, text, text),
  public.zalo_record_consent(text, text, text, text),
  public.zalo_unlink_by_chat(text),
  public.zalo_inbound_once(text, text),
  public.zalo_claim_outbox(int, int),
  public.zalo_outbox_result(uuid, text, text[], text, timestamptz),
  public.zalo_report_candidates(uuid, date),
  public.zalo_report_groups(uuid, date),
  public.zalo_enqueue_report(uuid, uuid, uuid, uuid, text, text, text, text),
  public.zalo_student_reminder_candidates(uuid, date),
  public.zalo_group_reminder_candidates(uuid, date),
  public.zalo_enqueue_reminder(uuid, uuid, text, text, text, uuid, text, date, text),
  public.zalo_issue_guardian_token(uuid, bytea)
to service_role;
