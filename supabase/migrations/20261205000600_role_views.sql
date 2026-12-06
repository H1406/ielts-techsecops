-- =============================================================================================
-- Audit item 2 (views): read models per role, with RLS still applied.
--
-- PROBLEM
--   * There were no views; each screen joined base tables itself, and every role read the same wide rows
--     (e.g. an assistant reading students also received e-mail and phone).
--   * A plain Postgres view runs with its OWNER's rights and bypasses RLS, so adding views naively would
--     open a hole.
--
-- WHAT THIS MIGRATION DOES
--   Views created WITH (security_invoker = true): they run with the caller's rights, so the RLS policies of
--   the underlying tables still decide which rows come back. The views only narrow COLUMNS and pre-join
--   what each role needs.
--     v_staff_students   staff (owner / teacher / assistant / centre manager): roster without contact data.
--     v_my_tasks         student: own released tasks with own status (BR-02 labels come from the UI).
--     v_my_grades        student: own grades with the task title; never other students' (BR-06).
--   Note: a view narrows columns but cannot stop a role from also selecting the base table. Hiding student
--   contact data from assistants for real needs the contact split listed under item 7 (follow-up).
-- =============================================================================================

create view public.v_staff_students with (security_invoker = true) as
  select s.id, s.tenant_id, s.full_name, s.birth_year, (s.user_id is not null) as activated,
         s.adult_report_opt_in, s.created_at,
         coalesce((select jsonb_agg(jsonb_build_object('class_id', e.class_id, 'status', e.status, 'joined_on', e.joined_on, 'left_on', e.left_on)
                                    order by e.joined_on)
                     from public.enrollments e where e.student_id = s.id), '[]'::jsonb) as enrollments
    from public.students s
   where app.can_student(s.id, 'student.read');
comment on view public.v_staff_students is 'Staff roster without contact fields (RLS of students/enrollments applies).';

create view public.v_my_tasks with (security_invoker = true) as
  select t.id as task_id, me.student_id, c.class_id, cl.name as class_name, c.week_start, t.task_date, t.skill, t.title,
         t.evidence_type, t.est_minutes, t.due_at, t.max_attempts,
         coalesce(s.status, 'not_started'::public.submission_status) as status, s.evidence_at, s.late_reason
    from (select app.my_student_ids() as student_id) me
    join public.enrollments e on e.student_id = me.student_id
    join public.challenges c on c.class_id = e.class_id and c.status <> 'draft'
    join public.classes cl on cl.id = c.class_id
    join public.tasks t on t.challenge_id = c.id
         and e.joined_on <= t.task_date and (e.left_on is null or e.left_on > t.task_date)
    left join public.submissions s on s.task_id = t.id and s.student_id = me.student_id;
comment on view public.v_my_tasks is 'Student: own released tasks (tasks RLS hides unreleased ones) with own submission status.';

create view public.v_my_grades with (security_invoker = true) as
  select g.id as grade_id, s.student_id, t.id as task_id, t.title, t.skill, t.task_date,
         g.criteria, g.overall, g.comment, s.graded_at
    from public.grades g
    join public.submissions s on s.id = g.submission_id
    join public.tasks t on t.id = s.task_id
   where s.student_id in (select app.my_student_ids());
comment on view public.v_my_grades is 'Student: own grades only (BR-06).';
