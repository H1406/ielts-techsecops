-- Sanity checks for the personalization mock tenant. Read-only. psql -f verify.sql (or paste into the SQL editor).
\set t '''7e570000-0000-4000-8000-000000000001'''

-- 1. Volume
select (select count(*) from public.classes where tenant_id = :t) classes,
       (select count(*) from public.students where tenant_id = :t) students,
       (select count(*) from public.tasks where tenant_id = :t) tasks,
       (select count(*) from public.task_questions where tenant_id = :t) questions,
       (select count(*) from public.submissions where tenant_id = :t) submissions,
       (select count(*) from public.submission_versions where tenant_id = :t) versions,
       (select count(*) from public.grades where tenant_id = :t) grades,
       (select count(*) from public.assessments where tenant_id = :t) assessments,
       (select count(*) from public.weekly_snapshots where tenant_id = :t) snapshots;

-- 2. Every BR-02 status is present
select status, count(*) from public.submissions where tenant_id = :t group by 1 order by 1;

-- 3. Completion per student per week (BR-03, from the frozen snapshots)
select st.full_name, string_agg(coalesce(ws.completion_pct::text, '—'), ' | ' order by ws.week_start) as completion_by_week
  from public.weekly_snapshots ws join public.students st on st.id = ws.student_id
 where ws.tenant_id = :t group by st.full_name order by 1;

-- 4. Naive skill map: accuracy per tag per student on quiz items (latest attempt per submission), lowest 3 tags.
--    A framework should beat this; ground_truth.json says what it should find.
with latest as (
  select distinct on (v.submission_id) v.submission_id, v.answers
    from public.submission_versions v where v.tenant_id = :t and v.answers is not null order by v.submission_id, v.created_at desc
), item as (
  select s.student_id, qt.tag,
         case when q.kind = 'gap' then lower(trim(l.answers ->> q.id::text)) in (select lower(x) from jsonb_array_elements_text(q.answer) x)
              else l.answers -> q.id::text = q.answer end as correct
    from latest l join public.submissions s on s.id = l.submission_id
    join public.task_questions q on q.task_id = s.task_id
    join personalization.question_tags qt on qt.question_id = q.id
), acc as (
  select student_id, tag, avg(coalesce(correct, false)::int) as acc, count(*) n from item group by 1, 2
)
select st.full_name, string_agg(tag || ' ' || round(acc, 2), ', ' order by acc) filter (where rk <= 3) as lowest_quiz_tags
  from (select *, row_number() over (partition by student_id order by acc) rk from acc) a
  join public.students st on st.id = a.student_id group by st.full_name order by 1;
