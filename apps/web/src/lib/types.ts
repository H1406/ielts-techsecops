import type { EvidenceType, ReportData, Skill, SubmissionStatus } from '@domain/mod.ts';

export interface TenantContext {
  tenantId: string;
  tenantName: string;
  roleKey: string;
  permissions: string[];
  settings: Record<string, unknown>;
}

export interface ClassSummary {
  id: string;
  name: string;
  bandMin: number | null;
  bandMax: number | null;
  term: string | null;
  studentCount: number;
  completionPct: number | null;
}

export interface GridCell { date: string; statuses: SubmissionStatus[] }
export interface GridRow { studentId: string; name: string; cells: GridCell[]; completionPct: number | null }
export interface ClassGrid { classId: string; className: string; days: string[]; rows: GridRow[] }

export interface TeacherDashboard {
  weekStart: string;
  classes: ClassSummary[];
  grids: ClassGrid[];
  alerts: { id: string; studentName: string; className: string; kind: 'consecutive_missed' | 'low_completion' }[];
  pendingGrading: number;
}

export interface RosterEntry {
  studentId: string;
  name: string;
  completionPct: number | null;
  baselineOverall: number | null;
  progressOverall: number | null;
}

export interface TaskItem {
  id: string;
  title: string;
  skill: Skill;
  taskDate: string;
  dueAt: string; // ISO
  estMinutes: number;
  evidenceType: EvidenceType;
  status: SubmissionStatus;
}

export interface ClassDetail {
  summary: ClassSummary;
  roster: RosterEntry[];
  challenge: { theme: string; weekStart: string; tasks: Omit<TaskItem, 'status'>[] } | null;
}

export interface StudentWeek {
  studentName: string;
  today: string;
  weekStart: string;
  tasks: TaskItem[];
}

export type GuardianReport = ReportData & { bodyText: string };
