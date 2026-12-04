// Data access. Every query runs under the signed-in user's JWT, so Postgres RLS decides what comes back;
// this file never filters by tenant for security, only for relevance.
import { completionStats, progressOf, type AssessmentRow, type SubmissionStatus } from '@domain/mod.ts';
import { currentWeek } from './dates.ts';
import { demoClassDetail, demoDashboard, demoGuardianReport, demoStudentWeek } from './demo.ts';
import { isDemo, supabase } from './supabase.ts';
import type { ClassDetail, ClassGrid, ClassSummary, GuardianReport, StudentWeek, TaskItem, TeacherDashboard } from './types.ts';

function db() {
  if (!supabase) throw new Error('Supabase is not configured');
  return supabase;
}

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

interface TaskRow {
  id: string; title: string; skill: TaskItem['skill']; task_date: string; due_at: string; est_minutes: number;
  evidence_type: TaskItem['evidenceType'];
  submissions?: { student_id: string; status: SubmissionStatus; evidence_at: string | null }[];
}

const TASK_COLS = 'id, title, skill, task_date, due_at, est_minutes, evidence_type';

function toTask(r: TaskRow): Omit<TaskItem, 'status'> {
  return { id: r.id, title: r.title, skill: r.skill, taskDate: r.task_date, dueAt: r.due_at, estMinutes: r.est_minutes, evidenceType: r.evidence_type };
}

/** BR-03 per student over released tasks up to today. */
function studentCompletion(tasks: TaskRow[], studentId: string, today: string) {
  return completionStats(
    tasks.filter((t) => t.task_date <= today).flatMap((t) =>
      (t.submissions ?? []).filter((s) => s.student_id === studentId)
        .map((s) => ({ status: s.status, evidenceAt: s.evidence_at ? new Date(s.evidence_at) : null, dueAt: new Date(t.due_at) }))),
  ).completionPct;
}

type ClassRow = { id: string; name: string; band_min: number | null; band_max: number | null; term: string | null };

async function loadClasses(): Promise<ClassRow[]> {
  return (check(await db().from('classes').select('id, name, band_min, band_max, term').is('archived_at', null).order('name')) ?? []) as ClassRow[];
}

async function loadEnrollments(classIds: string[]) {
  if (classIds.length === 0) return [];
  return check(await db().from('enrollments').select('class_id, student:students(id, full_name)')
    .in('class_id', classIds).eq('status', 'active')) as unknown as { class_id: string; student: { id: string; full_name: string } }[];
}

async function loadWeekTasks(weekStart: string, classIds: string[]) {
  if (classIds.length === 0) return [];
  return check(await db().from('challenges')
    .select(`id, class_id, theme, week_start, tasks(${TASK_COLS}, submissions(student_id, status, evidence_at))`)
    .eq('week_start', weekStart).in('class_id', classIds)) as unknown as { id: string; class_id: string; theme: string; week_start: string; tasks: TaskRow[] }[];
}

export async function getTeacherDashboard(): Promise<TeacherDashboard> {
  if (isDemo) return demoDashboard;
  const { today, weekStart, days } = currentWeek();
  const classes = await loadClasses();
  const ids = classes.map((c) => c.id);
  const [enrollments, challenges, alertsRes, pendingRes] = await Promise.all([
    loadEnrollments(ids),
    loadWeekTasks(weekStart, ids),
    db().from('teacher_alerts').select('id, kind, student:students(full_name), class:classes(name)').eq('week_start', weekStart),
    db().from('submissions').select('id, tasks!inner(skill)', { count: 'exact', head: true })
      .in('status', ['submitted', 'late']).in('tasks.skill', ['writing', 'speaking']),
  ]);

  const grids: ClassGrid[] = classes.map((c) => {
    const tasks = challenges.filter((ch) => ch.class_id === c.id).flatMap((ch) => ch.tasks);
    const rows = enrollments.filter((e) => e.class_id === c.id).map((e) => ({
      studentId: e.student.id,
      name: e.student.full_name,
      completionPct: studentCompletion(tasks, e.student.id, today),
      cells: days.map((date) => ({
        date,
        statuses: tasks.filter((t) => t.task_date === date)
          .flatMap((t) => (t.submissions ?? []).filter((s) => s.student_id === e.student.id).map((s) => s.status)),
      })),
    }));
    return { classId: c.id, className: c.name, days, rows };
  });

  const summaries: ClassSummary[] = classes.map((c) => {
    const g = grids.find((x) => x.classId === c.id)!;
    const pcts = g.rows.map((r) => r.completionPct).filter((p): p is number => p !== null);
    return {
      id: c.id, name: c.name, bandMin: c.band_min, bandMax: c.band_max, term: c.term,
      studentCount: g.rows.length,
      completionPct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
    };
  });

  const alerts = (check(alertsRes) as unknown as { id: string; kind: 'consecutive_missed' | 'low_completion'; student: { full_name: string }; class: { name: string } }[])
    .map((a) => ({ id: a.id, kind: a.kind, studentName: a.student.full_name, className: a.class.name }));

  if (pendingRes.error) throw new Error(pendingRes.error.message);
  return { weekStart, classes: summaries, grids, alerts, pendingGrading: pendingRes.count ?? 0 };
}

export async function listClasses(): Promise<ClassSummary[]> {
  return (await getTeacherDashboard()).classes;
}

export async function getClassDetail(id: string): Promise<ClassDetail | null> {
  if (isDemo) return demoClassDetail(id);
  const { today, weekStart } = currentWeek();
  const cls = check(await db().from('classes').select('id, name, band_min, band_max, term').eq('id', id).maybeSingle());
  if (!cls) return null;
  const [enrollments, challenges] = await Promise.all([loadEnrollments([id]), loadWeekTasks(weekStart, [id])]);
  const studentIds = enrollments.map((e) => e.student.id);
  const assessments = studentIds.length
    ? check(await db().from('assessments').select('student_id, kind, taken_on, overall, reading, listening, writing, speaking').in('student_id', studentIds))
    : [];
  const tasks = challenges.flatMap((c) => c.tasks);
  const roster = enrollments.map((e) => {
    const rows: AssessmentRow[] = (assessments as { student_id: string; kind: AssessmentRow['kind']; taken_on: string; overall: number | null }[])
      .filter((a) => a.student_id === e.student.id).map((a) => ({ ...a, takenOn: a.taken_on }));
    const p = progressOf(rows);
    return {
      studentId: e.student.id, name: e.student.full_name,
      completionPct: studentCompletion(tasks, e.student.id, today),
      baselineOverall: p?.baseline.overall ?? null,
      progressOverall: p?.delta.overall ?? null,
    };
  });
  const ch = challenges[0];
  return {
    summary: { id: cls.id, name: cls.name, bandMin: cls.band_min, bandMax: cls.band_max, term: cls.term, studentCount: roster.length,
               completionPct: null },
    roster,
    challenge: ch ? { theme: ch.theme, weekStart: ch.week_start, tasks: ch.tasks.map(toTask).sort((a, b) => a.taskDate.localeCompare(b.taskDate)) } : null,
  };
}

export async function getStudentWeek(): Promise<StudentWeek> {
  if (isDemo) return demoStudentWeek();
  const { today, weekStart } = currentWeek();
  const me = check(await db().from('students').select('id, full_name').limit(1).maybeSingle());
  if (!me) return { studentName: '', today, weekStart, tasks: [] };
  // RLS returns only released tasks of classes the student is enrolled in, and only their own submissions.
  const rows = check(await db().from('tasks')
    .select(`${TASK_COLS}, challenges!inner(week_start), submissions(student_id, status, evidence_at)`)
    .eq('challenges.week_start', weekStart).order('task_date').order('position')) as unknown as TaskRow[];
  return {
    studentName: me.full_name.split(' ').slice(-1)[0],
    today, weekStart,
    tasks: rows.map((r) => ({ ...toTask(r), status: r.submissions?.find((s) => s.student_id === me.id)?.status ?? 'not_started' })),
  };
}

export async function selfMarkTask(taskId: string): Promise<SubmissionStatus> {
  if (isDemo) return 'self_marked';
  return check(await db().rpc('self_mark', { p_task: taskId })) as SubmissionStatus;
}

/** FR-A03: guardian report through the token-validating Edge Function (no account needed). */
export async function getGuardianReport(token: string): Promise<GuardianReport | null> {
  if (isDemo) return demoGuardianReport(token);
  const { data, error } = await db().functions.invoke('api/guardian/report', { body: { token } });
  if (error) return null;
  return data as GuardianReport;
}
