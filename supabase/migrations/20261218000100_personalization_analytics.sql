-- Personalization impact analysis (teacher tool): one read-only RPC that returns everything the pure analysis
-- (supabase/functions/_shared/domain/personalization.ts, PaDataset) needs for ONE class, in its JSON shape.
--
-- Access: the caller needs report.review on the class (owner, class-scoped teacher in scope; not the assistant,
-- not students or guardians: the result lists every student's figures, BR-06 / FR-I05 "teacher only").
-- SECURITY DEFINER because the proposed `personalization` schema (supabase/mock/personalization/schema.sql) has no
-- client policies yet; the function reads it only when it exists, so it works with or without that schema.
-- It never returns submission content, answers, contacts or notes: statuses, times, scores and bands only.

create or replace function public.pa_dataset(p_class uuid, p_weeks int default 26) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_tenant uuid;
  v_class_name text;
  v_from date;
  v_has_variants boolean := to_regclass('personalization.variant_assignments') is not null
                            and to_regclass('personalization.task_variants') is not null;
  v_has_entrance boolean := to_regclass('personalization.entrance_exam_tasks') is not null;
  v_variants jsonb := '[]';
  v_assignments jsonb := '[]';
  v_entrance jsonb := '[]';
  v_students jsonb; v_tasks jsonb; v_work jsonb; v_assessments jsonb;
begin
  if auth.uid() is null then
    perform app.raise_error('auth.not_authenticated', '{}'::jsonb);
  end if;
  if not app.can_class(p_class, 'report.review') then
    perform app.raise_error('permission.denied', jsonb_build_object('class_id', p_class));
  end if;
  select c.tenant_id, c.name into v_tenant, v_class_name from public.classes c where c.id = p_class;
  v_from := current_date - 7 * least(greatest(coalesce(p_weeks, 26), 1), 104);

  if v_has_variants then
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('taskId', tv.task_id, 'groupId', tv.group_id, 'level', tv.level)), '[]')
        from personalization.task_variants tv join public.tasks t on t.id = tv.task_id
        join public.challenges ch on ch.id = t.challenge_id
       where ch.class_id = $1 and t.task_date >= $2 $q$ into v_variants using p_class, v_from;
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('taskId', va.task_id, 'studentId', va.student_id, 'level', va.level)), '[]')
        from personalization.variant_assignments va join public.tasks t on t.id = va.task_id
        join public.challenges ch on ch.id = t.challenge_id
       where ch.class_id = $1 and t.task_date >= $2 $q$ into v_assignments using p_class, v_from;
  end if;
  if v_has_entrance then
    execute $q$
      select coalesce(jsonb_agg(e.task_id), '[]') from personalization.entrance_exam_tasks e
        join public.tasks t on t.id = e.task_id join public.challenges ch on ch.id = t.challenge_id
       where ch.class_id = $1 $q$ into v_entrance using p_class;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'joinedOn', e.joined_on, 'leftOn', e.left_on)
                            order by s.full_name), '[]')
    into v_students
    from (select distinct on (student_id) student_id, joined_on, left_on from public.enrollments
           where class_id = p_class order by student_id, joined_on desc) e
    join public.students s on s.id = e.student_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'weekStart', ch.week_start, 'taskDate', t.task_date, 'dueAt', t.due_at, 'skill', t.skill,
           'diagnostic', v_entrance ? t.id::text,
           'groupId', v.value ->> 'groupId', 'level', v.value ->> 'level') order by t.task_date, t.position), '[]')
    into v_tasks
    from public.tasks t
    join public.challenges ch on ch.id = t.challenge_id
    left join lateral (select x.value from jsonb_array_elements(v_variants) x where x.value ->> 'taskId' = t.id::text limit 1) v on true
   where ch.class_id = p_class and t.task_date >= v_from and t.released_at is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
           'taskId', sub.task_id, 'studentId', sub.student_id, 'status', sub.status, 'evidenceAt', sub.evidence_at,
           'scorePct', q.score_pct, 'band', g.overall)), '[]')
    into v_work
    from public.submissions sub
    join public.tasks t on t.id = sub.task_id
    join public.challenges ch on ch.id = t.challenge_id
    left join public.grades g on g.submission_id = sub.id
    left join lateral (
      select round(100.0 * sv.score / nullif(sv.max_score, 0))::int as score_pct
        from public.submission_versions sv
       where sv.submission_id = sub.id and sv.score is not null and not sv.is_draft
       order by sv.created_at desc limit 1) q on true
   where ch.class_id = p_class and t.task_date >= v_from;

  select coalesce(jsonb_agg(jsonb_build_object(
           'studentId', a.student_id, 'kind', a.kind, 'takenOn', a.taken_on, 'overall', a.overall,
           'reading', a.reading, 'listening', a.listening, 'writing', a.writing, 'speaking', a.speaking) order by a.taken_on), '[]')
    into v_assessments
    from public.assessments a
   where a.student_id in (select student_id from public.enrollments where class_id = p_class);

  return jsonb_build_object(
    'classId', p_class, 'className', v_class_name, 'asOf', now(),
    'students', v_students, 'tasks', v_tasks, 'work', v_work, 'assignments', v_assignments, 'assessments', v_assessments);
end $$;

revoke all on function public.pa_dataset(uuid, int) from public, anon;
grant execute on function public.pa_dataset(uuid, int) to authenticated;
