-- =============================================================================================
-- Bug found on the staging cluster (self-hosted Supabase), present since 20261204000900.
--
-- PROBLEM
--   notif_claim() declares `email text`, but on Supabase auth.users.email is varchar(255). PL/pgSQL
--   RETURN QUERY does not cast, so every call failed with 42804 "Returned type character varying does not
--   match expected type text in column 9": the notification dispatcher (graded notices, digests, report
--   failures, FR-F04/G04/H05) never sent anything. The DB test stub declared email as text, which hid it
--   (the stub now uses varchar(255) like Supabase).
--
-- FIX
--   Same function, with the e-mail cast to text.
-- =============================================================================================

create or replace function public.notif_claim(p_limit int default 50, p_lease_seconds int default 120)
returns table (id uuid, tenant_id uuid, recipient_user uuid, student_id uuid, kind text, payload jsonb, attempts int,
               settings jsonb, email text, push jsonb, zalo_chat text)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
  with due as (
    select n.id from public.notifications n
     where n.status = 'pending' and n.scheduled_for <= now()
       and n.kind not in ('reminder_morning', 'reminder_evening')
       and (n.locked_until is null or n.locked_until < now())
     order by n.scheduled_for
     limit p_limit
     for update skip locked
  ), leased as (
    update public.notifications n set locked_until = now() + make_interval(secs => p_lease_seconds)
      from due where n.id = due.id
    returning n.*
  )
  select l.id, l.tenant_id, l.recipient_user, l.student_id, l.kind, l.payload, l.attempts, t.settings,
         coalesce(u.email::text, st.email),
         coalesce((select jsonb_agg(jsonb_build_object('endpoint', p.endpoint, 'keys', p.keys))
                     from public.push_subscriptions p where p.user_id = l.recipient_user), '[]'::jsonb),
         (select ch.chat_id from public.zalo_chats ch
           where ch.student_id = l.student_id and ch.target_kind = 'student' and ch.chat_kind = 'private' and ch.unlinked_at is null
           order by ch.linked_at desc limit 1)
    from leased l
    join public.tenants t on t.id = l.tenant_id
    left join auth.users u on u.id = l.recipient_user
    left join public.students st on st.id = l.student_id;
end $$;
