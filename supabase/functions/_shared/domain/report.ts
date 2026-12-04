// FR-H02/H03: weekly guardian report built only from frozen snapshot numbers, rendered from a fixed template.
import type { Skill } from './submission.ts';

export interface ReportData {
  studentName: string;
  weekStart: string;
  completionPct: number | null;
  onTimePct: number | null;
  completed: number;
  assignable: number;
  bySkill: Partial<Record<Skill, { done: number; assigned: number }>>;
  trend: { weekStart: string; completionPct: number | null }[]; // last 4 weeks incl. this one (the 1 chart)
  gradedThisWeek: { title: string; overall: number | null }[];
  gradedSinceLastReport: { title: string; overall: number | null }[]; // BR-12
  missedTitles: string[];
  teacherNote?: string | null;
}

const SKILL_VI: Record<Skill, string> = {
  reading: 'Reading', listening: 'Listening', writing: 'Writing', speaking: 'Speaking',
  vocabulary: 'Từ vựng', self_study: 'Tự học',
};

const fmtPct = (v: number | null) => (v === null ? '—' : `${v}%`);

/** Vietnamese report body. Words excluding numbers must stay ≤ 150 (FR-H02); tested. */
export function renderReportVi(d: ReportData): string {
  const lines: string[] = [];
  lines.push(`Báo cáo tuần ${d.weekStart} của ${d.studentName}.`);
  lines.push(`Hoàn thành ${d.completed}/${d.assignable} nhiệm vụ (${fmtPct(d.completionPct)}), đúng hạn ${fmtPct(d.onTimePct)}.`);
  const skills = Object.entries(d.bySkill)
    .filter(([, v]) => v && v.assigned > 0)
    .map(([k, v]) => `${SKILL_VI[k as Skill]} ${v!.done}/${v!.assigned}`);
  if (skills.length) lines.push(`Theo kỹ năng: ${skills.join(', ')}.`);
  if (d.gradedThisWeek.length) {
    lines.push(`Bài đã chấm: ${d.gradedThisWeek.map((g) => (g.overall == null ? g.title : `${g.title} (${g.overall})`)).join(', ')}.`);
  }
  if (d.gradedSinceLastReport.length) {
    lines.push(`Đã chấm thêm từ tuần trước: ${d.gradedSinceLastReport.map((g) => g.title).join(', ')}.`);
  }
  if (d.missedTitles.length) lines.push(`Còn bỏ lỡ: ${d.missedTitles.slice(0, 3).join(', ')}${d.missedTitles.length > 3 ? '…' : ''}.`);
  if (d.teacherNote?.trim()) lines.push(`Nhận xét của giáo viên: ${d.teacherNote.trim()}`);
  return lines.join('\n');
}

/** Count words that are not numbers/percentages (FR-H02 limit). */
export function wordsExcludingNumbers(text: string): number {
  return text.split(/\s+/u).filter((w) => w && !/^[\d.,/%()—:+-]+$/u.test(w)).length;
}
