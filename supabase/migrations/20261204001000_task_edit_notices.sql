-- FR-C07: when a released task is edited (task_edits row, written by app.tasks_log_edit), tell every student
-- currently enrolled in that class. At most one notice per task × student × local day: further edits that day
-- only refresh the pending notice. Sent 5 minutes after the edit so a burst of fixes lands as one message.
-- Not a BR-08 reminder (does not count toward the 2/day cap); delivered by the notification dispatcher,
-- which respects quiet hours. Payload: task id + title only (no scores, FR-G02).
create or replace function app.task_edits_notify() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tz text; v_local date; v_title text; v_class uuid;
begin
  select t.title, c.class_id into v_title, v_class
    from public.tasks t join public.challenges c on c.id = t.challenge_id
   where t.id = new.task_id and t.released_at is not null;
  if v_class is null then return new; end if;
  v_tz := app.tenant_tz(new.tenant_id);
  v_local := (now() at time zone v_tz)::date;

  insert into public.notifications (tenant_id, recipient_user, student_id, channel, kind, local_date, payload, dedupe_key, scheduled_for)
  select new.tenant_id, s.user_id, s.id, 'web_push', 'task_edited', v_local,
         jsonb_build_object('task_id', new.task_id, 'title', v_title),
         'task_edited:' || new.task_id || ':' || s.id || ':' || v_local, now() + interval '5 minutes'
    from public.enrollments e
    join public.students s on s.id = e.student_id
   where e.class_id = v_class and e.status = 'active' and e.left_on is null
  on conflict (dedupe_key) do update
    set payload = excluded.payload, scheduled_for = excluded.scheduled_for
    where public.notifications.status = 'pending';
  return new;
end $$;
create trigger task_edits_notify after insert on public.task_edits for each row execute function app.task_edits_notify();
