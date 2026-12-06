-- Zalo Bot channel: link codes, privacy constraints, consent, outbox idempotency, retries, RLS.
\set QUIET on
begin;

-- Fixtures (superuser) ----------------------------------------------------------------------
insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2');
insert into public.tenants (id, name) values ('10000000-0000-0000-0000-00000000000a', 'Tenant A');
insert into public.memberships (id, tenant_id, user_id, role_id, class_scoped)
select v.id::uuid, '10000000-0000-0000-0000-00000000000a', v.uid::uuid, r.id, v.scoped
from (values
  ('20000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', 'owner', false),
  ('20000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a2', 'assistant', true)
) v(id, uid, role_key, scoped)
join public.roles r on r.key = v.role_key and r.tenant_id is null;
insert into public.classes (id, tenant_id, name) values
  ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-00000000000a', 'A1'),
  ('30000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-00000000000a', 'A2');
insert into public.membership_class_scopes values ('20000000-0000-0000-0000-0000000000a2', '30000000-0000-0000-0000-0000000000a1');
insert into public.students (id, tenant_id, full_name, birth_year) values
  ('40000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', 'Minh', 2010);
insert into public.enrollments (tenant_id, class_id, student_id, joined_on) values
  ('10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-0000000000a1', '40000000-0000-0000-0000-0000000000c1', '2026-01-01');
insert into public.guardians (id, tenant_id, full_name) values
  ('50000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', 'Bố Minh');
insert into public.guardian_links (id, tenant_id, student_id, guardian_id) values
  ('51000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', '50000000-0000-0000-0000-0000000000c1');

-- Staff RPCs ---------------------------------------------------------------------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); end $$;
set local role authenticated;
do $$ begin
  -- TA: guardian links need guardian.write → forbidden
  begin
    perform public.zalo_create_link_code('guardian', '51000000-0000-0000-0000-0000000000c1', sha256('X'));
    raise exception 'FAIL: assistant created a guardian code';
  exception when insufficient_privilege then null; end;
  -- TA has no class.write at all
  begin
    perform public.zalo_create_link_code('class_group', '30000000-0000-0000-0000-0000000000a1', sha256('X'));
    raise exception 'FAIL: assistant created a class code';
  exception when insufficient_privilege then null; end;
  -- service-only RPCs are not callable by clients
  begin
    perform public.zalo_claim_outbox(1, 60);
    raise exception 'FAIL: authenticated called zalo_claim_outbox';
  exception when insufficient_privilege then null; end;
  begin
    perform public.zalo_redeem_link_code(sha256('X'), 'c', 'private', null, 'u');
    raise exception 'FAIL: authenticated redeemed a code';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); end $$;
set local role authenticated;
do $$ declare v_n int; begin
  perform public.zalo_create_link_code('guardian', '51000000-0000-0000-0000-0000000000c1', sha256('OLDCODE'));
  perform public.zalo_create_link_code('guardian', '51000000-0000-0000-0000-0000000000c1', sha256('GUARDCODE1'));
  perform public.zalo_create_link_code('class_group', '30000000-0000-0000-0000-0000000000a1', sha256('CLASSCODE1'));
  perform public.zalo_create_link_code('student', '40000000-0000-0000-0000-0000000000c1', sha256('STUDENTCO1'));
  begin
    perform public.zalo_create_link_code('student', '40000000-0000-0000-0000-0000000000c1', '\x00'::bytea);
    raise exception 'FAIL: accepted a non sha-256 hash';
  exception when invalid_parameter_value then null; end;
  assert public.my_has_perm('10000000-0000-0000-0000-00000000000a', 'report.send'), 'owner has report.send';
end $$;
reset role;

-- Redeeming (service role) ---------------------------------------------------------------------
do $$ declare r jsonb; begin
  assert (public.zalo_redeem_link_code(sha256('OLDCODE'), 'p1', 'private', 'Bố Minh', 'u1') ->> 'status') = 'invalid', 'older code was revoked';
  -- wrong chat kind: refused and NOT consumed
  assert (public.zalo_redeem_link_code(sha256('GUARDCODE1'), 'g1', 'group', 'X', 'u9') ->> 'status') = 'needs_private', 'guardian code refused in group';
  assert (public.zalo_redeem_link_code(sha256('CLASSCODE1'), 'p1', 'private', 'X', 'u1') ->> 'status') = 'needs_group', 'class code refused in private';
  r := public.zalo_redeem_link_code(sha256('GUARDCODE1'), 'p1', 'private', 'Bố Minh', 'u1');
  assert r ->> 'status' = 'linked' and r ->> 'target_kind' = 'guardian' and r ->> 'label' = 'Minh' and (r ->> 'needs_consent')::boolean, 'guardian linked: ' || r::text;
  assert (public.zalo_redeem_link_code(sha256('GUARDCODE1'), 'p2', 'private', 'X', 'u2') ->> 'status') = 'invalid', 'single use';
  assert (public.zalo_redeem_link_code(sha256('CLASSCODE1'), 'g1', 'group', 'Cô', 'u3') ->> 'status') = 'linked', 'class group linked';
  assert (public.zalo_redeem_link_code(sha256('STUDENTCO1'), 's1', 'private', 'Minh', 's1') ->> 'status') = 'linked', 'student linked';
  assert (select preferred_channel from public.guardians where id = '50000000-0000-0000-0000-0000000000c1') = 'zalo', 'guardian prefers zalo';
end $$;

-- Privacy constraint: a personal target can never be bound to a group chat.
do $$ begin
  begin
    insert into public.zalo_chats (tenant_id, chat_id, chat_kind, target_kind, guardian_link_id)
    values ('10000000-0000-0000-0000-00000000000a', 'g1', 'group', 'guardian', '51000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL: guardian bound to a group';
  exception when check_violation then null; end;
end $$;

-- Consent and inbound idempotency ---------------------------------------------------------------
do $$ begin
  assert public.zalo_record_consent('g1', 'u3', 'Cô', 'zalo-v1') = 0, 'consent never taken from a group';
  assert public.zalo_record_consent('p1', 'u1', 'Bố Minh', 'zalo-v1') = 1, 'consent recorded';
  assert (select consent_record ->> 'via' from public.guardian_links where id = '51000000-0000-0000-0000-0000000000c1') = 'zalo_bot', 'consent channel recorded';
  assert public.zalo_record_consent('p1', 'u1', 'Bố Minh', 'zalo-v1') = 0, 'consent recorded once';
  assert public.zalo_inbound_once('msg-1', 'p1') = true, 'first delivery';
  assert public.zalo_inbound_once('msg-1', 'p1') = false, 'duplicate delivery';
end $$;

-- Outbox: idempotent enqueue, lease, retry, final failure notifies the teacher ----------------------
do $$ declare v_report uuid; v_chat uuid; v_group uuid; v_item record; v_out uuid; begin
  insert into public.weekly_reports (tenant_id, student_id, week_start, data, body_text)
  values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-0000000000c1', '2026-12-07', '{}', 'x') returning id into v_report;
  select id into v_chat from public.zalo_chats where chat_id = 'p1' and unlinked_at is null;
  select id into v_group from public.zalo_chats where chat_id = 'g1' and unlinked_at is null;

  assert (select count(*) from public.zalo_report_candidates('10000000-0000-0000-0000-00000000000a', '2026-12-07')) = 2, 'guardian + student candidates';

  assert public.zalo_enqueue_report('10000000-0000-0000-0000-00000000000a', v_report, '51000000-0000-0000-0000-0000000000c1', v_chat,
                                    'report_guardian', 'body', 'guardian_token', 'k1') = true, 'enqueued';
  assert public.zalo_enqueue_report('10000000-0000-0000-0000-00000000000a', v_report, '51000000-0000-0000-0000-0000000000c1', v_chat,
                                    'report_guardian', 'body', 'guardian_token', 'k1') = false, 'enqueue is idempotent';
  assert public.zalo_enqueue_report('10000000-0000-0000-0000-00000000000a', v_report, null, v_chat, 'report_student', 'b', 'app', 'k2') = true, 'own copy';
  assert public.zalo_enqueue_report('10000000-0000-0000-0000-00000000000a', v_report, null, v_chat, 'report_student', 'b', 'app', 'k3') = true, 'second outbox row';
  assert (select count(*) from public.report_deliveries where report_id = v_report) = 2, 'one delivery per recipient (own copy unique despite null)';

  -- student reminder writes the canonical BR-08 notification; a second channel with the same key is refused
  assert public.zalo_enqueue_reminder('10000000-0000-0000-0000-00000000000a', v_chat, 'reminder_student', 'r', 'zk1',
           '40000000-0000-0000-0000-0000000000c1', 'reminder_morning', '2026-12-07', 'reminder:morning:s:2026-12-07') = true, 'reminder';
  assert public.zalo_enqueue_reminder('10000000-0000-0000-0000-00000000000a', v_chat, 'reminder_student', 'r', 'zk2',
           '40000000-0000-0000-0000-0000000000c1', 'reminder_morning', '2026-12-07', 'reminder:morning:s:2026-12-07') = false, 'same reminder never twice';
  assert public.zalo_enqueue_reminder('10000000-0000-0000-0000-00000000000a', v_group, 'reminder_group', 'g', 'zk3') = true, 'group reminder';

  -- lease: claimed rows are not handed out twice
  assert (select count(*) from public.zalo_claim_outbox(10, 120)) = 5, 'claims all due rows';
  assert (select count(*) from public.zalo_claim_outbox(10, 120)) = 0, 'leased rows are not claimed again';

  select id into v_out from public.zalo_outbox where dedupe_key = 'k1';
  perform public.zalo_outbox_result(v_out, 'deferred', '{}', null, now() + interval '1 hour');
  assert (select attempts from public.zalo_outbox where id = v_out) = 0, 'deferral is not an attempt';
  perform public.zalo_outbox_result(v_out, 'retry', '{}', 'boom', now() + interval '10 minutes');
  assert (select attempts from public.zalo_outbox where id = v_out) = 1, 'retry counted';
  perform public.zalo_outbox_result(v_out, 'failed', '{}', 'gave up', null);
  assert (select d.status from public.report_deliveries d join public.zalo_outbox o on o.report_delivery_id = d.id where o.id = v_out) = 'failed', 'delivery failed';
  assert (select count(*) from public.notifications where kind = 'report_failed') = 1, 'teacher told once (owner holds report.send)';

  select id into v_out from public.zalo_outbox where dedupe_key = 'k2';
  perform public.zalo_outbox_result(v_out, 'sent', array['m1'], null, null);
  assert (select d.status from public.report_deliveries d join public.zalo_outbox o on o.report_delivery_id = d.id where o.id = v_out) = 'sent', 'delivery sent';

  -- issuing a guardian token stores only the hash
  assert public.zalo_issue_guardian_token('51000000-0000-0000-0000-0000000000c1', sha256('tok')) is not null, 'token issued';
end $$;

-- RLS: TA sees the class group, never the guardian chat; retry needs report.send ------------------
do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true); end $$;
set local role authenticated;
do $$ declare v_delivery uuid; begin
  assert (select count(*) from public.zalo_chats where target_kind = 'class_group') = 1, 'TA sees class group in scope';
  assert (select count(*) from public.zalo_chats where target_kind = 'guardian') = 0, 'TA never sees guardian chats';
  assert (select count(*) from public.zalo_outbox) = 0, 'TA cannot read the outbox';
  -- No policy and (since 20261205000800) no grant: reading link codes is refused outright.
  begin
    perform count(*) from public.zalo_link_codes;
    raise exception 'FAIL: a client read zalo_link_codes';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ declare v_delivery uuid; begin
  select d.id into v_delivery from public.report_deliveries d where status = 'failed' limit 1;
  perform set_config('test.delivery', v_delivery::text, true);
end $$;
set local role authenticated;
do $$ begin
  begin
    perform public.zalo_retry_delivery(current_setting('test.delivery')::uuid);
    raise exception 'FAIL: TA retried a delivery';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true); end $$;
set local role authenticated;
do $$ begin
  assert (select count(*) from public.zalo_chats) = 3, 'owner sees every chat';
  assert public.zalo_retry_delivery(current_setting('test.delivery')::uuid) = 1, 'owner requeues the failed delivery';
  perform public.zalo_unlink_chat((select id from public.zalo_chats where chat_id = 'g1'));
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.zalo_outbox o join public.zalo_chats c on c.id = o.zalo_chat_id
           where c.chat_id = 'g1' and o.status in ('pending', 'sending')) = 0, 'unlinking cancels pending group messages';
  assert public.zalo_unlink_by_chat('p1') = 1, '/stop unlinks the private chat';
end $$;

\echo 'zalo: all assertions passed'
rollback;
