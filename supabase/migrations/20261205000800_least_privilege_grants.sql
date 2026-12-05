-- =============================================================================================
-- Audit item 3: least-privilege GRANTs under RLS (defence in depth).
--
-- PROBLEM
--   * Supabase's default privileges gave anon AND authenticated ALL privileges (incl. TRUNCATE, TRIGGER,
--     REFERENCES) on every public table. RLS was the only barrier, and RLS does not apply to TRUNCATE.
--     anon has no policy anywhere (guardians read through the API), so it needed no table access at all.
--   * Functions created after 20261204000500_rls.sql kept the default EXECUTE for PUBLIC, so anon could
--     call helpers such as app.task_class().
--   * New tables would silently inherit the same broad grants.
--
-- WHAT THIS MIGRATION DOES
--   1. Revokes every table/view/sequence privilege from anon and authenticated in schema public.
--   2. Re-grants authenticated exactly the commands its RLS policies allow, table by table
--      (SELECT / INSERT / UPDATE / DELETE derived from pg_policies, so grants and policies cannot drift),
--      SELECT on the security-invoker views, and column-level UPDATE where only some columns may change:
--        tenants (name, settings)       — status is system/operator-managed (item 1)
--        submissions (status)           — staff may only excuse / un-excuse (item 2)
--        profiles (full_name, phone, locale)
--   3. Functions that were executable through PUBLIC are now executable only by authenticated and
--      service_role (anon loses access). Functions already restricted keep their explicit grants.
--   4. Default privileges: future tables, sequences and functions in public grant nothing to anon/
--      authenticated/PUBLIC. Every new migration must GRANT what its policies need (CLAUDE.md §9).
-- service_role (scheduler / API, BYPASSRLS) keeps its privileges.
-- =============================================================================================

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

do $$
declare r record;
begin
  for r in
    select c.relname,
           bool_or(p.cmd in ('SELECT', 'ALL')) as can_select,
           bool_or(p.cmd in ('INSERT', 'ALL')) as can_insert,
           bool_or(p.cmd in ('UPDATE', 'ALL')) as can_update,
           bool_or(p.cmd in ('DELETE', 'ALL')) as can_delete
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
      join pg_policies p on p.schemaname = 'public' and p.tablename = c.relname and 'authenticated' = any(p.roles)
     where c.relkind = 'r'
     group by c.relname
  loop
    if r.can_select then execute format('grant select on public.%I to authenticated', r.relname); end if;
    if r.can_insert then execute format('grant insert on public.%I to authenticated', r.relname); end if;
    if r.can_update and r.relname not in ('tenants', 'submissions', 'profiles') then
      execute format('grant update on public.%I to authenticated', r.relname);
    end if;
    if r.can_delete then execute format('grant delete on public.%I to authenticated', r.relname); end if;
  end loop;
end $$;

grant update (name, settings) on public.tenants to authenticated;
grant update (status) on public.submissions to authenticated;
grant update (full_name, phone, locale) on public.profiles to authenticated;

-- Security-invoker views (RLS of the base tables applies).
grant select on public.v_staff_students, public.v_my_tasks, public.v_my_grades to authenticated;

-- Functions: PUBLIC → authenticated + service_role, in public and app.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app')
       and p.prokind = 'f'
       and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
  loop
    execute format('revoke execute on function %s from public', f.sig);
    execute format('grant execute on function %s to authenticated, service_role', f.sig);
  end loop;
end $$;
revoke all on all functions in schema public from anon;
revoke all on all functions in schema app from anon;

-- Dev-only helper from seed.sql must never be callable outside local development.
do $$ begin
  if to_regprocedure('public.dev_claim_demo_tenant()') is not null then
    revoke all on function public.dev_claim_demo_tenant() from public, anon;
  end if;
end $$;

-- Future objects grant nothing by default.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon;
alter default privileges in schema app revoke execute on functions from public, anon;
