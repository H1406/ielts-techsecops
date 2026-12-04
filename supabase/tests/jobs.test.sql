-- Scheduler job API: idempotency and privileges (NFR-R02).
begin;
do $$ begin
  assert public.job_claim('freeze_week', 't:2026-12-13') = true, 'first claim wins';
  assert public.job_claim('freeze_week', 't:2026-12-13') = false, 'second claim loses';
  perform public.job_finish('freeze_week', 't:2026-12-13', false, 'boom');
  assert public.job_claim('freeze_week', 't:2026-12-13') = true, 'failed run can be retried';
  perform public.job_finish('freeze_week', 't:2026-12-13', true);
  assert public.job_claim('freeze_week', 't:2026-12-13') = false, 'succeeded run is never repeated';
end $$;

set local role authenticated;
do $$ begin
  begin
    perform public.job_claim('x', 'y');
    raise exception 'FAIL: authenticated user called job_claim';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
\echo 'jobs: all assertions passed'
rollback;
