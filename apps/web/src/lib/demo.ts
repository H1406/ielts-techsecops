// Sample data for demo mode (no Supabase env). Mirrors the shapes the real API returns.
import { addDays, completionStats, defaultDueAt, DEFAULT_TENANT_SETTINGS as S, renderReportVi, type SubmissionStatus } from '@domain/mod.ts';
import { currentWeek } from './dates.ts';
import type { ClassDetail, GuardianReport, StudentWeek, TaskItem, TeacherDashboard } from './types.ts';

const { today, weekStart, days } = currentWeek();

const tasks: Omit<TaskItem, 'status'>[] = ([
  { id: 't1', title: 'Vocabulary: Environment (20 từ)', skill: 'vocabulary', taskDate: days[0], estMinutes: 20, evidenceType: 'self_mark', dueAt: '' },
  { id: 't2', title: 'Writing Task 2: Public transport', skill: 'writing', taskDate: days[0], estMinutes: 40, evidenceType: 'text_or_photo', dueAt: '' },
  { id: 't3', title: 'Speaking Part 2: A place you visited', skill: 'speaking', taskDate: days[1], estMinutes: 15, evidenceType: 'audio', dueAt: '' },
  { id: 't4', title: 'Vocabulary review + collocations', skill: 'self_study', taskDate: days[2], estMinutes: 30, evidenceType: 'self_mark', dueAt: '' },
  { id: 't5', title: 'Writing Task 1: Line graph', skill: 'writing', taskDate: days[3], estMinutes: 35, evidenceType: 'text_or_photo', dueAt: '' },
  { id: 't6', title: 'Speaking Part 3: Environment', skill: 'speaking', taskDate: days[4], estMinutes: 20, evidenceType: 'audio', dueAt: '' },
] satisfies Omit<TaskItem, 'status'>[]).map((t) => ({ ...t, dueAt: defaultDueAt(t.taskDate, S).toISOString() }));

/** Plausible statuses relative to today: past days mostly done, future not started. */
function statusFor(seed: number, taskDate: string): SubmissionStatus {
  if (taskDate > today) return 'not_started';
  if (taskDate === today) return seed % 3 === 0 ? 'in_progress' : seed % 3 === 1 ? 'submitted' : 'not_started';
  return (['submitted', 'graded', 'late', 'missed', 'submitted', 'self_marked'] as const)[seed % 6];
}

const studentsA = ['Nguyễn Văn Minh', 'Lê Quốc Bảo', 'Phạm Thu Trang', 'Đỗ Gia Huy', 'Vũ Khánh Linh'];
const studentsB = ['Trần Thị Hoa', 'Hoàng Đức Anh', 'Bùi Ngọc Mai', 'Đặng Minh Khôi'];

function grid(classId: string, className: string, names: string[], offset: number) {
  const rows = names.map((name, i) => {
    const items = tasks.map((t, j) => ({ t, status: t.evidenceType === 'self_mark' && t.taskDate < today && (i + j) % 6 === 0 ? 'self_marked' as const : statusFor(i * 7 + j + offset, t.taskDate) }));
    const stats = completionStats(items.filter((x) => x.t.taskDate <= today).map((x) => ({ status: x.status, dueAt: new Date(x.t.dueAt), evidenceAt: null })));
    return {
      studentId: `${classId}-s${i}`,
      name,
      completionPct: stats.completionPct,
      cells: days.map((date) => ({ date, statuses: items.filter((x) => x.t.taskDate === date).map((x) => x.status) })),
    };
  });
  return { classId, className, days, rows };
}

const gridA = grid('c1', 'IELTS 5.5 → 6.5 (T3–T5)', studentsA, 0);
const gridB = grid('c2', 'IELTS 6.0 → 7.0 (T7)', studentsB, 3);
const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
};

export const demoDashboard: TeacherDashboard = {
  weekStart,
  classes: [
    { id: 'c1', name: gridA.className, bandMin: 5.5, bandMax: 6.5, term: 'Khóa 12/2026', studentCount: studentsA.length, completionPct: avg(gridA.rows.map((r) => r.completionPct)) },
    { id: 'c2', name: gridB.className, bandMin: 6, bandMax: 7, term: 'Khóa 12/2026', studentCount: studentsB.length, completionPct: avg(gridB.rows.map((r) => r.completionPct)) },
  ],
  grids: [gridA, gridB],
  alerts: [
    { id: 'a1', studentName: 'Đỗ Gia Huy', className: gridA.className, kind: 'consecutive_missed' },
    { id: 'a2', studentName: 'Đặng Minh Khôi', className: gridB.className, kind: 'low_completion' },
  ],
  pendingGrading: 7,
};

export function demoClassDetail(id: string): ClassDetail | null {
  const summary = demoDashboard.classes.find((c) => c.id === id);
  const g = demoDashboard.grids.find((x) => x.classId === id);
  if (!summary || !g) return null;
  return {
    summary,
    roster: g.rows.map((r, i) => ({
      studentId: r.studentId, name: r.name, completionPct: r.completionPct,
      baselineOverall: i === 3 ? null : 5 + (i % 3) * 0.5,
      progressOverall: i === 3 ? null : (i % 2) * 0.5,
    })),
    challenge: { theme: 'Environment & Transport', weekStart, tasks },
  };
}

export function demoStudentWeek(): StudentWeek {
  return {
    studentName: 'Minh',
    today,
    weekStart,
    tasks: tasks.map((t, j) => ({ ...t, status: j === 2 && t.taskDate < today ? 'not_started' : statusFor(j * 2 + 1, t.taskDate) })),
  };
}

export function demoGuardianReport(token: string): GuardianReport | null {
  if (token !== 'demo') return null;
  const prevWeek = addDays(weekStart, -7);
  const data = {
    studentName: 'Nguyễn Văn Minh',
    weekStart: prevWeek,
    completionPct: 83, onTimePct: 67, completed: 5, assignable: 6,
    bySkill: { writing: { done: 2, assigned: 2 }, speaking: { done: 1, assigned: 2 }, vocabulary: { done: 2, assigned: 2 } },
    trend: [
      { weekStart: addDays(prevWeek, -21), completionPct: 50 },
      { weekStart: addDays(prevWeek, -14), completionPct: 67 },
      { weekStart: addDays(prevWeek, -7), completionPct: 67 },
      { weekStart: prevWeek, completionPct: 83 },
    ],
    gradedThisWeek: [{ title: 'Writing Task 2: Public transport', overall: 6 }],
    gradedSinceLastReport: [],
    missedTitles: ['Speaking Part 3: Environment'],
    teacherNote: 'Minh tiến bộ rõ ở Writing, tuần sau cần luyện Speaking đều hơn.',
  };
  return { ...data, bodyText: renderReportVi(data) };
}
