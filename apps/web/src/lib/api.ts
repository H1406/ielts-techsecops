// Data access. Every query runs under the signed-in user's JWT, so Postgres RLS decides what comes back;
// this file never filters by tenant for security, only for relevance. In demo mode (no Supabase env)
// every call is served by the in-memory store in demo.ts.
import {
  addDays, analyzePersonalization, completionStats, demoPersonalizationDataset, type ImpactAnalysis, progressOf, resolveSettings, zonedToInstant,
  type AssessmentRow, type LateReason, type ReportData, type SubmissionStatus, type TenantSettings,
} from '@domain/mod.ts';
import { currentWeek } from './dates.ts';
import * as demo from './demo.ts';
import { isDemo, supabase } from './supabase.ts';
import type {
  AlertView,
  CalendarCell, ChallengePayload, ClassCalendar, ClassDetail, ClassGrid, ClassInput, ClassSummary, GradeView, GradingItem,
  GradingSubmission, GuardianReport, HomeworkInput, HomeworkListItem, HomeworkPatch, HomeworkResults, PromptMediaItem,
  QuizAttemptResult, ReportReviewRow, StaffHomework, StudentProfile, StudentQuiz, StudentRecord, StudentWeek, SubmissionVersion,
  TaskDetail, TaskItem, TeacherDashboard, TemplateSummary,
} from './types.ts';
import * as hwDemo from './demoHomework.ts';

function db() {
  if (!supabase) throw new Error('Supabase is not configured');
  return supabase;
}

function check<T>(res: { data: T; error: { message: string; code?: string } | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data;
}

/** The tenant the signed-in user is working in (set by AuthProvider; R3 adds switching, FR-A04). */
let activeTenant: { id: string; settings: TenantSettings } | null = null;
export function setActiveTenant(t: { id: string; settings: unknown } | null) {
  activeTenant = t ? { id: t.id, settings: resolveSettings(t.settings as never) } : null;
}
function tenantId(): string {
  if (!activeTenant) throw new Error('No active tenant');
  return activeTenant.id;
}
export const tenantSettings = (): TenantSettings => (isDemo ? demo.demoSettings() : activeTenant?.settings ?? resolveSettings(null));

async function myUserId(): Promise<string | null> {
  const { data } = await db().auth.getSession();
  return data.session?.user.id ?? null;
}

interface TaskRow {
  id: string; title: string; skill: TaskItem['skill']; task_date: string; due_at: string; est_minutes: number;
  evidence_type: TaskItem['evidenceType']; released_at?: string | null;
  submissions?: { student_id: string; status: SubmissionStatus; evidence_at: string | null }[];
}

const TASK_COLS = 'id, title, skill, task_date, due_at, est_minutes, evidence_type, released_at';

function toTask(r: TaskRow): Omit<TaskItem, 'status'> {
  return { id: r.id, title: r.title, skill: r.skill, taskDate: r.task_date, dueAt: r.due_at, estMinutes: r.est_minutes, evidenceType: r.evidence_type };
}

/** A released task with no submission row yet counts as not started (rows are created lazily, ensure_submissions). */
function cellFor(t: TaskRow, studentId: string, today: string): CalendarCell | null {
  const s = t.submissions?.find((x) => x.student_id === studentId);
  if (s) return { status: s.status, evidenceAt: s.evidence_at };
  return t.task_date <= today ? { status: 'not_started', evidenceAt: null } : null;
}

/** BR-03 per student over tasks whose day has arrived. */
function studentCompletion(tasks: TaskRow[], studentId: string, today: string) {
  return completionStats(tasks.filter((t) => t.task_date <= today).flatMap((t) => {
    const c = cellFor(t, studentId, today);
    return c ? [{ status: c.status, evidenceAt: c.evidenceAt ? new Date(c.evidenceAt) : null, dueAt: new Date(t.due_at) }] : [];
  })).completionPct;
}

type ClassRow = { id: string; name: string; band_min: number | null; band_max: number | null; term: string | null };

async function loadClasses(): Promise<ClassRow[]> {
  return (check(await db().from('classes').select('id, name, band_min, band_max, term').is('archived_at', null).order('name')) ?? []) as ClassRow[];
}

/** Students enrolled in the class at any time during the week (FR-B04: history is kept after leaving). */
async function loadEnrollments(classIds: string[], weekStart?: string) {
  if (classIds.length === 0) return [];
  let q = db().from('enrollments').select('class_id, joined_on, left_on, status, student:students(id, full_name)').in('class_id', classIds);
  if (!weekStart) q = q.eq('status', 'active');
  const rows = check(await q) as unknown as { class_id: string; joined_on: string; left_on: string | null; student: { id: string; full_name: string } }[];
  if (!weekStart) return rows;
  const weekEnd = addDays(weekStart, 6);
  return rows.filter((r) => r.joined_on <= weekEnd && (!r.left_on || r.left_on >= weekStart));
}

async function loadWeekTasks(weekStart: string, classIds: string[]) {
  if (classIds.length === 0) return [];
  return check(await db().from('challenges')
    .select(`id, class_id, theme, week_start, tasks(${TASK_COLS}, submissions(student_id, status, evidence_at))`)
    .eq('week_start', weekStart).in('class_id', classIds)) as unknown as { id: string; class_id: string; theme: string; week_start: string; tasks: TaskRow[] }[];
}

// ================================================================== teacher: dashboard + calendar (FR-I01)

export async function getTeacherDashboard(): Promise<TeacherDashboard> {
  if (isDemo) return demo.demoDashboard();
  const { today, weekStart, days } = currentWeek();
  const classes = await loadClasses();
  const ids = classes.map((c) => c.id);
  const [enrollments, challenges, alertsRes, pendingRes] = await Promise.all([
    loadEnrollments(ids),
    loadWeekTasks(weekStart, ids),
    db().from('teacher_alerts').select('id, kind, detail, created_at, digested_at, student_id, student:students(full_name), class:classes(name)')
      .eq('week_start', weekStart).order('created_at', { ascending: false }),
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
        statuses: tasks.filter((t) => t.task_date === date).flatMap((t) => { const x = cellFor(t, e.student.id, today); return x ? [x.status] : []; }),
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

  const alerts = (check(alertsRes) as unknown as {
    id: string; kind: AlertView['kind']; detail: AlertView['detail'] | null; created_at: string; digested_at: string | null;
    student_id: string; student: { full_name: string }; class: { name: string };
  }[]).map((a): AlertView => ({
    id: a.id, kind: a.kind, studentId: a.student_id, studentName: a.student.full_name, className: a.class.name,
    detail: a.detail ?? {}, createdAt: a.created_at, digested: !!a.digested_at,
  }));

  if (pendingRes.error) throw new Error(pendingRes.error.message);
  return { weekStart, classes: summaries, grids, alerts, pendingGrading: pendingRes.count ?? 0 };
}

export async function listClasses(): Promise<ClassSummary[]> {
  if (isDemo) return demo.demoClasses();
  return (await getTeacherDashboard()).classes;
}

/** Class calendar: every student × task status for one week (any week, past or future). */
export async function getClassCalendar(classId: string, weekStart: string): Promise<ClassCalendar | null> {
  if (isDemo) return demo.demoClassCalendar(classId, weekStart);
  const { today } = currentWeek();
  const cls = check(await db().from('classes').select('id, name').eq('id', classId).maybeSingle()) as { id: string; name: string } | null;
  if (!cls) return null;
  const [enrollments, challenges] = await Promise.all([loadEnrollments([classId], weekStart), loadWeekTasks(weekStart, [classId])]);
  const ch = challenges[0];
  const tasks = (ch?.tasks ?? []).sort((a, b) => a.task_date.localeCompare(b.task_date) || a.due_at.localeCompare(b.due_at));
  const seen = new Set<string>();
  return {
    classId, className: cls.name, weekStart, theme: ch?.theme ?? null,
    tasks: tasks.map(toTask),
    rows: enrollments.filter((e) => !seen.has(e.student.id) && seen.add(e.student.id))
      .sort((a, b) => a.student.full_name.localeCompare(b.student.full_name, 'vi'))
      .map((e) => ({
        studentId: e.student.id, name: e.student.full_name,
        byTask: Object.fromEntries(tasks.flatMap((t) => { const c = cellFor(t, e.student.id, today); return c ? [[t.id, c]] : []; })),
      })),
  };
}

export async function getClassDetail(id: string): Promise<ClassDetail | null> {
  if (isDemo) return demo.demoClassDetail(id);
  const { today, weekStart } = currentWeek();
  const cls = check(await db().from('classes').select('id, name, band_min, band_max, term').eq('id', id).maybeSingle()) as ClassRow | null;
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
  const pcts = roster.map((r) => r.completionPct).filter((p): p is number => p !== null);
  const ch = challenges[0];
  return {
    summary: { id: cls.id, name: cls.name, bandMin: cls.band_min, bandMax: cls.band_max, term: cls.term, studentCount: roster.length,
               completionPct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null },
    roster,
    challenge: ch ? { theme: ch.theme, weekStart: ch.week_start, tasks: ch.tasks.map(toTask).sort((a, b) => a.taskDate.localeCompare(b.taskDate)) } : null,
  };
}

// ================================================================== student (FR-D)

async function myStudent(): Promise<{ id: string; full_name: string; tenant_id: string } | null> {
  const uid = await myUserId();
  if (!uid) return null;
  return check(await db().from('students').select('id, full_name, tenant_id').eq('user_id', uid).limit(1).maybeSingle()) as { id: string; full_name: string; tenant_id: string } | null;
}

export async function getStudentWeek(weekStart = currentWeek().weekStart): Promise<StudentWeek> {
  if (isDemo) return demo.demoStudentWeek(weekStart);
  const { today } = currentWeek();
  const me = await myStudent();
  if (!me) return { studentName: '', today, weekStart, tasks: [] };
  // RLS returns only released tasks of classes the student is enrolled in, and only their own submissions.
  const rows = check(await db().from('tasks')
    .select(`${TASK_COLS}, challenges!inner(week_start), submissions(student_id, status, evidence_at)`)
    .eq('challenges.week_start', weekStart).order('task_date').order('position')) as unknown as TaskRow[];
  return {
    studentName: me.full_name.split(' ').slice(-1)[0],
    today, weekStart,
    tasks: rows.map((r) => {
      const c = cellFor(r, me.id, today) ?? { status: 'not_started' as const, evidenceAt: null };
      return { ...toTask(r), status: c.status, evidenceAt: c.evidenceAt };
    }),
  };
}

export async function getTaskDetail(taskId: string): Promise<TaskDetail | null> {
  if (isDemo) return demo.demoTaskDetail(taskId);
  const me = await myStudent();
  const r = check(await db().from('tasks')
    .select(`${TASK_COLS}, prompt, prompt_media, min_words, min_audio_seconds, challenge:challenges!inner(week_start),
      submissions(id, student_id, status, evidence_at, late_reason,
        submission_versions(created_at, body_text, word_count, file_paths, audio_seconds, is_draft),
        grades(overall, criteria, comment))`)
    .eq('id', taskId).maybeSingle()) as unknown as (Omit<TaskRow, 'submissions'> & {
      prompt: string; prompt_media: { type: 'image' | 'link'; url?: string; path?: string }[]; min_words: number | null; min_audio_seconds: number | null;
      challenge: { week_start: string };
      submissions: { id: string; student_id: string; status: SubmissionStatus; evidence_at: string | null; late_reason: LateReason | null;
        submission_versions: { created_at: string; body_text: string | null; word_count: number | null; file_paths: string[]; audio_seconds: number | null; is_draft: boolean }[];
        grades: GradeView | GradeView[] | null }[];
    }) | null;
  if (!r || !me) return null;
  const s = r.submissions.find((x) => x.student_id === me.id);
  const versions: SubmissionVersion[] = (s?.submission_versions ?? [])
    .map((v) => ({ createdAt: v.created_at, bodyText: v.body_text, wordCount: v.word_count, files: v.file_paths, audioSeconds: v.audio_seconds, isDraft: v.is_draft }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latestText = [...versions].reverse().find((v) => v.bodyText)?.bodyText ?? '';
  const grade = Array.isArray(s?.grades) ? s.grades[0] ?? null : s?.grades ?? null;
  return {
    task: { ...toTask(r), status: s?.status ?? 'not_started', evidenceAt: s?.evidence_at ?? null, prompt: r.prompt,
            minWords: r.min_words, minAudioSeconds: r.min_audio_seconds, promptMedia: await signMedia(r.prompt_media ?? []) },
    weekStart: r.challenge.week_start,
    submissionId: s?.id ?? null,
    draftText: latestText,
    lateReason: s?.late_reason ?? null,
    versions: versions.filter((v) => !v.isDraft),
    grade,
  };
}

/** FR-D02 autosave; also marks the submission in_progress (BR-02). Returns the submission id. */
export async function saveDraft(taskId: string, body: string): Promise<string> {
  if (isDemo) { demo.demoSaveDraft(taskId, body); return taskId; }
  return check(await db().rpc('save_draft', { p_task: taskId, p_body: body })) as string;
}

/** Upload one evidence file to submissions/<tenant>/<student>/<submission>/… (storage RLS checks the student folder). */
export async function uploadEvidence(taskId: string, file: Blob, name: string, draftText: string): Promise<string> {
  if (isDemo) return name;
  const me = await myStudent();
  if (!me) throw new Error('not a student');
  const submissionId = await saveDraft(taskId, draftText);
  const safe = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(-60);
  const path = `${me.tenant_id}/${me.id}/${submissionId}/${Date.now()}-${safe}`;
  check(await db().storage.from('submissions').upload(path, file, { contentType: file.type || undefined, upsert: false }));
  return path;
}

/** FR-D02/D03/D05: the server re-checks evidence (BR-04) and classifies on-time/late/missed (BR-05). */
export async function submitWork(taskId: string, ev: { body: string | null; files: string[]; audioSeconds: number | null }): Promise<SubmissionStatus> {
  if (isDemo) return demo.demoSubmit(taskId, ev);
  return check(await db().rpc('submit_work', { p_task: taskId, p_body: ev.body, p_file_paths: ev.files, p_audio_seconds: ev.audioSeconds })) as SubmissionStatus;
}

export async function selfMarkTask(taskId: string, note?: string): Promise<SubmissionStatus> {
  if (isDemo) return demo.demoSubmit(taskId, { body: note ?? null, files: [], audioSeconds: null });
  return check(await db().rpc('self_mark', { p_task: taskId, p_note: note ?? null })) as SubmissionStatus;
}

/** FR-D06: one-tap reason, hidden from guardians. */
export async function setLateReason(taskId: string, reason: LateReason): Promise<void> {
  if (isDemo) { demo.demoSetLateReason(taskId, reason); return; }
  check(await db().rpc('set_late_reason', { p_task: taskId, p_reason: reason }));
}

// ================================================================== grading (FR-F01/F02)

export async function getGradingQueue(): Promise<GradingItem[]> {
  if (isDemo) return demo.demoGradingQueue();
  const rows = check(await db().from('submissions')
    .select('id, status, evidence_at, student:students(full_name), task:tasks!inner(title, skill, task_date, challenge:challenges!inner(class_id, class:classes(name)))')
    .in('status', ['submitted', 'late']).in('task.skill', ['writing', 'speaking'])
    .order('evidence_at', { ascending: true })) as unknown as {
      id: string; status: SubmissionStatus; evidence_at: string | null; student: { full_name: string };
      task: { title: string; skill: 'writing' | 'speaking'; task_date: string; challenge: { class_id: string; class: { name: string } } };
    }[];
  return rows.map((r) => ({
    submissionId: r.id, studentName: r.student.full_name, classId: r.task.challenge.class_id, className: r.task.challenge.class.name,
    taskTitle: r.task.title, skill: r.task.skill, taskDate: r.task.task_date, status: r.status, evidenceAt: r.evidence_at,
  }));
}

export async function getGradingSubmission(id: string): Promise<GradingSubmission | null> {
  if (isDemo) return demo.demoGradingSubmission(id);
  const item = (await getGradingQueue()).find((i) => i.submissionId === id);
  if (!item) return null;
  const r = check(await db().from('submissions')
    .select('task:tasks(prompt), submission_versions(created_at, body_text, word_count, file_paths, audio_seconds, is_draft)')
    .eq('id', id).single()) as unknown as {
      task: { prompt: string };
      submission_versions: { created_at: string; body_text: string | null; word_count: number | null; file_paths: string[]; audio_seconds: number | null; is_draft: boolean }[];
    };
  const finals = r.submission_versions.filter((v) => !v.is_draft).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const last = finals[finals.length - 1];
  let files: GradingSubmission['files'] = [];
  if (last?.file_paths.length) {
    const signed = check(await db().storage.from('submissions').createSignedUrls(last.file_paths, 3600)) ?? [];
    files = signed.map((s, i) => {
      const name = last.file_paths[i].split('/').pop() ?? '';
      return { name, url: s.signedUrl ?? '', kind: /\.(webm|mp3|m4a|mp4|ogg)$/i.test(name) ? 'audio' as const : 'image' as const };
    });
  }
  return { item, prompt: r.task.prompt, bodyText: last?.body_text ?? null, wordCount: last?.word_count ?? null, files,
           audioSeconds: last?.audio_seconds ?? null, versionCount: finals.length };
}

/** FR-F02: criteria (overall computed by the caller with IELTS rounding) or comment only; the DB trigger marks it graded. */
export async function saveGrade(submissionId: string, g: GradeView): Promise<void> {
  if (isDemo) { demo.demoSaveGrade(submissionId, g); return; }
  check(await db().from('grades').upsert({
    tenant_id: tenantId(), submission_id: submissionId, criteria: g.criteria, overall: g.overall, comment: g.comment,
    graded_by: await myUserId(),
  }, { onConflict: 'submission_id' }));
}

// ================================================================== authoring (FR-C)

export async function getChallenge(classId: string, weekStart: string): Promise<(ChallengePayload & { released: boolean }) | null> {
  if (isDemo) { const p = demo.demoChallenge(classId, weekStart); return p && { ...p, released: false }; }
  const r = check(await db().from('challenges')
    .select('theme, challenge_vocab(term, meaning, example, position), tasks(id, task_date, skill, evidence_type, title, prompt, est_minutes, due_at, min_words, min_audio_seconds, position, released_at)')
    .eq('class_id', classId).eq('week_start', weekStart).maybeSingle()) as unknown as {
      theme: string; challenge_vocab: { term: string; meaning: string | null; example: string | null; position: number }[];
      tasks: { id: string; task_date: string; skill: TaskItem['skill']; evidence_type: TaskItem['evidenceType']; title: string; prompt: string;
        est_minutes: number; due_at: string; min_words: number | null; min_audio_seconds: number | null; position: number; released_at: string | null }[];
    } | null;
  if (!r) return null;
  const tz = tenantSettings().timezone;
  const hhmm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz });
  return {
    theme: r.theme,
    released: r.tasks.some((t) => t.released_at),
    vocab: r.challenge_vocab.sort((a, b) => a.position - b.position).map((v) => ({ term: v.term, meaning: v.meaning ?? '', example: v.example ?? '' })),
    tasks: r.tasks.sort((a, b) => a.task_date.localeCompare(b.task_date) || a.position - b.position).map((t) => ({
      id: t.id,
      dayOffset: Math.round((Date.parse(`${t.task_date}T00:00:00Z`) - Date.parse(`${weekStart}T00:00:00Z`)) / 864e5),
      skill: t.skill, evidenceType: t.evidence_type, title: t.title, prompt: t.prompt, estMinutes: t.est_minutes,
      dueTime: hhmm.format(new Date(t.due_at)), minWords: t.min_words, minAudioSeconds: t.min_audio_seconds,
    })),
  };
}

/**
 * FR-C01/C02/C04/C07: create or update the challenge of each class for the week. Existing tasks are
 * updated in place (the DB logs edits of released tasks, C07); removed tasks are deleted only if not released.
 * Publishing schedules the challenge; daily mode releases days that have already arrived immediately.
 */
export async function saveChallenge(classIds: string[], weekStart: string, p: ChallengePayload,
  opts: { publish: boolean; releaseMode: 'daily' | 'all_at_publish' }): Promise<void> {
  if (isDemo) { demo.demoSaveChallenge(classIds, weekStart, p); return; }
  const s = tenantSettings();
  const { today } = currentWeek();
  const uid = await myUserId();
  for (const classId of classIds) {
    const existing = check(await db().from('challenges').select('id, status, tasks(id, released_at)').eq('class_id', classId).eq('week_start', weekStart).maybeSingle()) as
      { id: string; status: string; tasks: { id: string; released_at: string | null }[] } | null;
    const status = opts.publish ? (existing?.status === 'running' ? 'running' : 'scheduled') : (existing?.status ?? 'draft');
    const ch = check(await db().from('challenges').upsert({
      ...(existing ? { id: existing.id } : {}),
      tenant_id: tenantId(), class_id: classId, week_start: weekStart, theme: p.theme.trim(), release_mode: opts.releaseMode, status,
      published_at: opts.publish ? new Date().toISOString() : null, created_by: uid,
    }, { onConflict: 'class_id,week_start' }).select('id').single()) as { id: string };

    check(await db().from('challenge_vocab').delete().eq('challenge_id', ch.id));
    if (p.vocab.length) {
      check(await db().from('challenge_vocab').insert(p.vocab.filter((v) => v.term.trim()).map((v, i) => ({
        tenant_id: tenantId(), challenge_id: ch.id, term: v.term.trim(), meaning: v.meaning || null, example: v.example || null, position: i,
      }))));
    }

    // Only reuse task ids when saving the same class (copying to other classes creates new tasks).
    const own = new Set((existing?.tasks ?? []).map((t) => t.id));
    const keep = new Set(p.tasks.map((t) => t.id).filter((id): id is string => !!id && own.has(id)));
    const removed = (existing?.tasks ?? []).filter((t) => !keep.has(t.id));
    if (removed.some((t) => t.released_at)) throw Object.assign(new Error('released task cannot be deleted'), { code: 'released_delete' });
    if (removed.length) check(await db().from('tasks').delete().in('id', removed.map((t) => t.id)));

    const released = opts.publish && (opts.releaseMode === 'all_at_publish');
    for (const [i, t] of p.tasks.entries()) {
      const taskDate = addDays(weekStart, t.dayOffset);
      const row = {
        tenant_id: tenantId(), challenge_id: ch.id, task_date: taskDate, skill: t.skill, evidence_type: t.evidenceType,
        title: t.title.trim(), prompt: t.prompt, est_minutes: t.estMinutes, due_at: zonedToInstant(taskDate, t.dueTime, s.timezone).toISOString(),
        min_words: t.minWords, min_audio_seconds: t.minAudioSeconds, position: i,
      };
      const releaseNow = opts.publish && (released || taskDate <= today);
      if (t.id && keep.has(t.id)) {
        check(await db().from('tasks').update(row).eq('id', t.id));
        if (releaseNow) check(await db().from('tasks').update({ released_at: new Date().toISOString() }).eq('id', t.id).is('released_at', null));
      } else {
        check(await db().from('tasks').insert({ ...row, released_at: releaseNow ? new Date().toISOString() : null }));
      }
    }
  }
}

export async function listTemplates(): Promise<TemplateSummary[]> {
  if (isDemo) return demo.demoTemplates();
  return (check(await db().from('challenge_templates').select('id, name, payload').order('created_at', { ascending: false })) ?? []) as TemplateSummary[];
}

export async function saveTemplate(name: string, payload: ChallengePayload): Promise<void> {
  if (isDemo) { demo.demoSaveTemplate(name, payload); return; }
  const clean = { ...payload, tasks: payload.tasks.map((t) => ({ ...t, id: undefined })) };
  check(await db().from('challenge_templates').insert({ tenant_id: tenantId(), name, payload: clean, created_by: await myUserId() }));
}

// ================================================================== classes & students (FR-B, FR-J)

export async function createClass(input: ClassInput): Promise<string> {
  if (isDemo) return demo.demoCreateClass(input);
  return (check(await db().from('classes').insert({ tenant_id: tenantId(), name: input.name, band_min: input.bandMin, band_max: input.bandMax, term: input.term })
    .select('id').single()) as { id: string }).id;
}

export async function updateClass(id: string, input: ClassInput): Promise<void> {
  if (isDemo) { demo.demoUpdateClass(id, input); return; }
  check(await db().from('classes').update({ name: input.name, band_min: input.bandMin, band_max: input.bandMax, term: input.term }).eq('id', id));
}

/** FR-B01: archive keeps all history. */
export async function archiveClass(id: string): Promise<void> {
  if (isDemo) { demo.demoArchiveClass(id); return; }
  check(await db().from('classes').update({ archived_at: new Date().toISOString() }).eq('id', id));
}

/** FR-B02: add students (one or many from CSV) and enrol them in the class. */
export async function addStudents(classId: string, rows: Omit<StudentRecord, 'id' | 'activated'>[]): Promise<number> {
  if (isDemo) return demo.demoAddStudents(classId, rows);
  if (rows.length === 0) return 0;
  const created = check(await db().from('students').insert(rows.map((r) => ({
    tenant_id: tenantId(), full_name: r.fullName, birth_year: r.birthYear, email: r.email, phone: r.phone,
  }))).select('id')) as { id: string }[];
  check(await db().from('enrollments').insert(created.map((s) => ({ tenant_id: tenantId(), class_id: classId, student_id: s.id }))));
  return created.length;
}

export async function getStudentProfile(studentId: string, canSeeGuardians: boolean): Promise<StudentProfile | null> {
  if (isDemo) { const p = demo.demoStudentProfile(studentId); return p && { ...p, guardians: canSeeGuardians ? p.guardians : null }; }
  const s = check(await db().from('students').select('id, full_name, birth_year, email, phone, user_id').eq('id', studentId).maybeSingle()) as
    { id: string; full_name: string; birth_year: number | null; email: string | null; phone: string | null; user_id: string | null } | null;
  if (!s) return null;
  const [as, notes, links] = await Promise.all([
    db().from('assessments').select('id, kind, taken_on, overall, reading, listening, writing, speaking').eq('student_id', studentId).order('taken_on'),
    db().from('teacher_notes').select('id, body, created_at').eq('student_id', studentId).order('created_at', { ascending: false }),
    canSeeGuardians
      ? db().from('guardian_links').select('id, relationship, consent_at, guardian:guardians(id, full_name, phone, email)').eq('student_id', studentId).is('revoked_at', null)
      : Promise.resolve({ data: null, error: null }),
  ]);
  return {
    student: { id: s.id, fullName: s.full_name, birthYear: s.birth_year, email: s.email, phone: s.phone, activated: !!s.user_id },
    assessments: (check(as) as { id: string; kind: AssessmentRow['kind']; taken_on: string; overall: number | null; reading: number | null; listening: number | null; writing: number | null; speaking: number | null }[])
      .map((a) => ({ ...a, takenOn: a.taken_on })),
    // RLS hides private notes from anyone without note.private (assistants, students, guardians).
    notes: ((notes.data ?? []) as { id: string; body: string; created_at: string }[]).map((n) => ({ id: n.id, body: n.body, createdAt: n.created_at })),
    guardians: links.data === null ? null : (check(links) as unknown as { id: string; relationship: string | null; consent_at: string | null; guardian: { id: string; full_name: string; phone: string | null; email: string | null } }[])
      .map((l) => ({ linkId: l.id, guardianId: l.guardian.id, fullName: l.guardian.full_name, phone: l.guardian.phone, email: l.guardian.email, relationship: l.relationship, consentAt: l.consent_at })),
  };
}

export async function addAssessment(studentId: string, a: { kind: AssessmentRow['kind']; takenOn: string; overall: number | null; reading: number | null; listening: number | null; writing: number | null; speaking: number | null }): Promise<void> {
  if (isDemo) { demo.demoAddAssessment(studentId, a); return; }
  check(await db().from('assessments').insert({
    tenant_id: tenantId(), student_id: studentId, kind: a.kind, taken_on: a.takenOn, overall: a.overall,
    reading: a.reading, listening: a.listening, writing: a.writing, speaking: a.speaking, created_by: await myUserId(),
  }));
}

/** FR-B05: private note — never shown to student, guardian or in reports. */
export async function addNote(studentId: string, body: string): Promise<void> {
  if (isDemo) { demo.demoAddNote(studentId, body); return; }
  check(await db().from('teacher_notes').insert({ tenant_id: tenantId(), student_id: studentId, body, author_id: await myUserId() }));
}

/** FR-B03: guardian record + link. Consent is recorded later (invite link or Zalo /dongy), never here. */
export async function addGuardian(studentId: string, g: { fullName: string; phone: string | null; email: string | null; relationship: string | null }): Promise<void> {
  if (isDemo) { demo.demoAddGuardian(studentId, g); return; }
  const guardian = check(await db().from('guardians').insert({ tenant_id: tenantId(), full_name: g.fullName, phone: g.phone, email: g.email, preferred_channel: 'zalo' })
    .select('id').single()) as { id: string };
  check(await db().from('guardian_links').insert({ tenant_id: tenantId(), student_id: studentId, guardian_id: guardian.id, relationship: g.relationship }));
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * FR-A01/B03: create a 7-day invitation. The raw token (256 bit) only lives in the link; the DB stores its
 * SHA-256. The link carries it in the URL fragment so it never reaches server logs.
 */
export async function createInvite(kind: 'student' | 'guardian', targetId: string): Promise<string> {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  if (!isDemo) {
    check(await db().from('invitations').insert({
      tenant_id: tenantId(), kind, token_hash: `\\x${await sha256Hex(token)}`, created_by: await myUserId(),
      ...(kind === 'student' ? { student_id: targetId } : { guardian_link_id: targetId }),
    }));
  }
  return `${window.location.origin}/invite#${token}`;
}

export async function acceptInvite(token: string, consent: boolean): Promise<{ kind: string }> {
  if (isDemo) return { kind: 'student' };
  const { data, error } = await db().functions.invoke('api/invites/accept', { body: { token, consent, consentTextVersion: 'invite-v1' } });
  if (error) {
    const status = (error as { context?: Response }).context?.status;
    throw Object.assign(new Error(error.message), { code: status === 422 ? 'consent_required' : status === 409 ? 'already_used' : 'invalid' });
  }
  return data as { kind: string };
}

/** Zalo linking (§8 "Zalo channel"): one-time code for a guardian link, a student or a class group. */
export async function createZaloLinkCode(targetKind: 'guardian' | 'student' | 'class_group', targetId: string): Promise<{ code: string; instructions: string; expiresAt: string }> {
  if (isDemo) return { code: 'DEMO2-CODE7', instructions: targetKind === 'class_group' ? '@bot /link DEMO2-CODE7' : '/link DEMO2-CODE7', expiresAt: new Date(Date.now() + 72 * 3600e3).toISOString() };
  const { data, error } = await db().functions.invoke('api/zalo/link-codes', { body: { targetKind, targetId } });
  if (error) throw new Error(error.message);
  return data as { code: string; instructions: string; expiresAt: string };
}

// ================================================================== weekly reports (FR-H04)

export async function listReports(weekStart: string): Promise<ReportReviewRow[]> {
  if (isDemo) return demo.demoReports(weekStart);
  const rows = check(await db().from('weekly_reports')
    .select('id, student_id, week_start, status, teacher_note, data, student:students(full_name, enrollments(status, class:classes(name)))')
    .eq('week_start', weekStart)) as unknown as {
      id: string; student_id: string; week_start: string; status: ReportReviewRow['status']; teacher_note: string | null; data: ReportData;
      student: { full_name: string; enrollments: { status: string; class: { name: string } }[] };
    }[];
  return rows.map((r) => ({
    id: r.id, studentId: r.student_id, studentName: r.student.full_name, weekStart: r.week_start, status: r.status, teacherNote: r.teacher_note, data: r.data,
    classNames: r.student.enrollments.filter((e) => e.status === 'active').map((e) => e.class.name),
  }));
}

/** Edit note / hold / approve. BR-12: the DB refuses any change once sent. */
export async function updateReport(id: string, patch: { status?: ReportReviewRow['status']; teacherNote?: string | null }): Promise<void> {
  if (isDemo) { demo.demoUpdateReport(id, patch); return; }
  check(await db().from('weekly_reports').update({
    ...(patch.status ? { status: patch.status, reviewed_by: await myUserId() } : {}),
    ...(patch.teacherNote !== undefined ? { teacher_note: patch.teacherNote } : {}),
  }).eq('id', id).neq('status', 'sent'));
}

/** Error from the `api` Edge Function with its HTTP status and `{ error: { code } }`. */
async function invokeError(error: unknown): Promise<Error & { code: string; status: number | null }> {
  const res = (error as { context?: Response }).context;
  let code = 'error';
  try { code = ((await res?.clone().json()) as { error?: { code?: string } })?.error?.code ?? code; } catch { /* not JSON */ }
  return Object.assign(new Error(code), { code, status: res?.status ?? null });
}

/** FR-H04 "send one": approve + send this report now (server checks report.send). */
export async function sendReportNow(id: string): Promise<{ enqueued: number }> {
  if (isDemo) return demo.demoSendReportNow(id);
  const { data, error } = await db().functions.invoke(`api/reports/${id}/send`, { method: 'POST' });
  if (error) throw await invokeError(error);
  return data as { enqueued: number };
}

export type DeliveryStatus = 'pending' | 'sent' | 'delivered' | 'opened' | 'failed';
export interface DeliveryView { id: string; reportId: string; guardianLinkId: string | null; status: DeliveryStatus; attempts: number }

/** FR-H05 delivery tracking for the review screen (needs report.review). */
export async function listDeliveries(weekStart: string): Promise<DeliveryView[]> {
  if (isDemo) return demo.demoDeliveries(weekStart);
  const { data, error } = await db().functions.invoke(`api/zalo/deliveries?tenantId=${tenantId()}&weekStart=${weekStart}`, { method: 'GET' });
  if (error) throw await invokeError(error);
  return (data as { deliveries: DeliveryView[] }).deliveries;
}

/** Retry a failed delivery now (needs report.send). */
export async function retryDelivery(id: string): Promise<void> {
  if (isDemo) { demo.demoRetryDelivery(id); return; }
  const { error } = await db().functions.invoke(`api/zalo/deliveries/${id}/retry`, { method: 'POST' });
  if (error) throw await invokeError(error);
}

// ================================================================== data governance (FR-K02)

/** Deletes the student, their work, reports and files. Backups age out by `backupsExpireAt`. */
export async function deleteStudent(id: string): Promise<{ filesDeleted: number; backupsExpireAt: string }> {
  if (isDemo) return demo.demoDeleteStudent(id);
  const { data, error } = await db().functions.invoke(`api/students/${id}`, { method: 'DELETE' });
  if (error) throw await invokeError(error);
  return data as { filesDeleted: number; backupsExpireAt: string };
}

// ================================================================== web push (FR-G01, NFR-C02)

/** VAPID public key from the server; null when push is not configured there. */
export async function pushPublicKey(): Promise<string | null> {
  if (isDemo) return null;
  const { data, error } = await db().functions.invoke('api/push/public-key', { method: 'GET' });
  if (error) return null;
  return (data as { publicKey: string | null }).publicKey;
}

export async function savePushSubscription(sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<void> {
  const userId = await myUserId();
  check(await db().from('push_subscriptions').upsert({ user_id: userId, endpoint: sub.endpoint, keys: sub.keys }, { onConflict: 'endpoint' }));
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  check(await db().from('push_subscriptions').delete().eq('endpoint', endpoint));
}

// ================================================================== settings + export (NFR-M02, FR-K01)

export async function getSettings(): Promise<TenantSettings> {
  if (isDemo) return demo.demoSettings();
  const r = check(await db().from('tenants').select('settings').eq('id', tenantId()).single()) as { settings: unknown };
  return resolveSettings(r.settings as never);
}

export async function saveSettings(next: TenantSettings): Promise<void> {
  if (isDemo) { demo.demoSaveSettings(next); return; }
  check(await db().from('tenants').update({ settings: next }).eq('id', tenantId()));
  setActiveTenant({ id: tenantId(), settings: next });
}

const EXPORT_TABLES = [
  'classes', 'students', 'enrollments', 'guardians', 'guardian_links', 'challenges', 'challenge_vocab', 'tasks', 'task_edits',
  'submissions', 'submission_versions', 'grades', 'assessments', 'weekly_snapshots', 'weekly_reports', 'report_deliveries',
  'teacher_notes', 'teacher_alerts', 'audit_log',
] as const;

/** FR-K01: every table the caller can read (RLS), paged. Uploaded files are listed by path in submission_versions. */
export async function exportTenant(): Promise<Record<string, Record<string, unknown>[]>> {
  if (isDemo) return demo.demoExport();
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const table of EXPORT_TABLES) {
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; ; from += 1000) {
      const page = check(await db().from(table).select('*').range(from, from + 999)) as Record<string, unknown>[];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    out[table] = rows;
  }
  return out;
}

/** FR-A03: guardian report through the token-validating Edge Function (no account needed). */
export async function getGuardianReport(token: string): Promise<GuardianReport | null> {
  if (isDemo) return demo.demoGuardianReport(token);
  const { data, error } = await db().functions.invoke('api/guardian/report', { body: { token } });
  if (error) return null;
  return data as GuardianReport;
}

// ================================================================== web homework (FR-HW)
// Quizzes go through the `api` Edge Function: answer keys never reach the browser before the reveal rule allows.

async function callApi<T>(path: string, method: 'GET' | 'POST' | 'PUT', body?: unknown): Promise<T> {
  const { data, error } = await db().functions.invoke(path, { method, body: body as Record<string, unknown> | undefined });
  if (error) throw await invokeError(error);
  return data as T;
}

/** Turn stored task-media paths into short-lived signed URLs (storage RLS decides who may read them, SEC-08). */
async function signMedia(items: { type: 'image' | 'link'; url?: string; path?: string }[]): Promise<PromptMediaItem[]> {
  if (isDemo) return hwDemo.demoSignMedia(items);
  const paths = items.filter((m) => m.type === 'image' && m.path).map((m) => m.path!);
  const signed = new Map<string, string>();
  if (paths.length) {
    const res = check(await db().storage.from('task-media').createSignedUrls(paths, 3600)) ?? [];
    res.forEach((x, i) => { if (x.signedUrl) signed.set(paths[i], x.signedUrl); });
  }
  return items.flatMap((m): PromptMediaItem[] => {
    if (m.path) { const url = signed.get(m.path); return url ? [{ type: 'image', path: m.path, url }] : []; }
    return m.url ? [{ type: m.type, url: m.url }] : [];
  });
}

export const signTaskMedia = signMedia;

/** Upload one prompt image (already compressed) to task-media/<tenant>/<uuid>.jpg; returns the stored path. */
export async function uploadTaskImage(file: Blob): Promise<string> {
  if (isDemo) return hwDemo.demoUploadImage(file);
  const path = `${tenantId()}/${crypto.randomUUID()}.jpg`;
  check(await db().storage.from('task-media').upload(path, file, { contentType: 'image/jpeg', upsert: false }));
  return path;
}

/** Every task of the week per class, as homework cards with done/assigned (BR-03 numerator statuses). */
export async function listHomework(weekStart: string): Promise<HomeworkListItem[]> {
  if (isDemo) return hwDemo.demoListHomework(weekStart);
  const classes = await loadClasses();
  if (!classes.length) return [];
  const rows = check(await db().from('challenges')
    .select('class_id, tasks(id, title, skill, evidence_type, task_date, due_at, released_at, task_questions(count), submissions(status))')
    .eq('week_start', weekStart).in('class_id', classes.map((c) => c.id))) as unknown as {
      class_id: string;
      tasks: { id: string; title: string; skill: TaskItem['skill']; evidence_type: TaskItem['evidenceType']; task_date: string; due_at: string;
        released_at: string | null; task_questions: { count: number }[]; submissions: { status: SubmissionStatus }[] }[];
    }[];
  return rows.flatMap((ch) => ch.tasks.map((t): HomeworkListItem => {
    const subs = t.submissions.filter((x) => x.status !== 'excused');
    return {
      id: t.id, classId: ch.class_id, className: classes.find((c) => c.id === ch.class_id)?.name ?? '', title: t.title, skill: t.skill,
      evidenceType: t.evidence_type, taskDate: t.task_date, dueAt: t.due_at, released: !!t.released_at,
      questionCount: t.task_questions?.[0]?.count ?? 0, assigned: subs.length,
      completed: subs.filter((x) => ['submitted', 'late', 'self_marked', 'graded'].includes(x.status)).length,
    };
  })).sort((a, b) => a.taskDate.localeCompare(b.taskDate) || a.className.localeCompare(b.className, 'vi'));
}

export async function createHomework(input: HomeworkInput): Promise<{ classId: string; taskId: string; released: boolean }[]> {
  if (isDemo) return hwDemo.demoCreateHomework(input);
  return (await callApi<{ items: { classId: string; taskId: string; released: boolean }[] }>('api/homework', 'POST', input)).items;
}

export async function getHomework(id: string): Promise<StaffHomework | null> {
  if (isDemo) return hwDemo.demoGetHomework(id);
  try { return await callApi<StaffHomework>(`api/homework/${id}`, 'GET'); } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

export async function updateHomework(id: string, patch: HomeworkPatch): Promise<{ rescored: number }> {
  if (isDemo) return hwDemo.demoUpdateHomework(id, patch);
  return callApi<{ rescored: number }>(`api/homework/${id}`, 'PUT', patch);
}

export async function getHomeworkResults(id: string): Promise<HomeworkResults> {
  if (isDemo) return hwDemo.demoHomeworkResults(id);
  return callApi<HomeworkResults>(`api/homework/${id}/results`, 'GET');
}

export async function getStudentQuiz(id: string): Promise<StudentQuiz> {
  if (isDemo) return hwDemo.demoStudentQuiz(id);
  return callApi<StudentQuiz>(`api/homework/${id}/quiz`, 'GET');
}

export async function submitQuiz(id: string, answers: Record<string, unknown>): Promise<QuizAttemptResult> {
  if (isDemo) return hwDemo.demoSubmitQuiz(id, answers as never);
  return callApi<QuizAttemptResult>(`api/homework/${id}/attempts`, 'POST', { answers });
}

// ================================================================== personalization impact analysis (teacher only)
// Figures come from GET /api/analytics/personalization (pa_dataset + domain/personalization.ts). The DA agent
// answers through POST /api/analytics/personalization/ask (DeepSeek, pseudonymised data only).

export interface AgentAnswer { answer: string; model: string; steps: { tool: string; args: Record<string, unknown> }[]; usage: { promptTokens: number; completionTokens: number } }

export async function getPersonalizationImpact(classId: string, start?: string | null): Promise<ImpactAnalysis> {
  if (isDemo) return demoPersonalizationImpact(classId, start);
  const q = new URLSearchParams({ classId, ...(start ? { start } : {}) });
  return callApi<ImpactAnalysis>(`api/analytics/personalization?${q}`, 'GET');
}

export async function askPersonalizationAgent(classId: string, start: string | null, question: string): Promise<AgentAnswer> {
  if (isDemo) throw Object.assign(new Error('demo'), { code: 'demo_mode', status: null });
  return callApi<AgentAnswer>('api/analytics/personalization/ask', 'POST', { classId, ...(start ? { start } : {}), ...(question.trim() ? { question: question.trim() } : {}) });
}

/** Demo mode: a made-up 6-week history for the class's demo students (3 weeks standard, then 3 weeks with levels). */
function demoPersonalizationImpact(classId: string, start?: string | null): ImpactAnalysis {
  const D = demo.demoInternals;
  const students = D.studentsOf(classId).map((s) => ({ id: s.id, name: s.fullName }));
  const ds = demoPersonalizationDataset({ classId, className: D.className(classId), today: currentWeek().today, students });
  return analyzePersonalization(ds, { startWeek: start ?? null });
}
