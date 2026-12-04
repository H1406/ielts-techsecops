import type {
  Answer, AnswerReveal, AssessmentRow, EvidenceType, LateReason, PublicQuestion, Question, ReportData, Skill, SubmissionStatus,
} from '@domain/mod.ts';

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
  alerts: AlertView[];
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
  /** First qualifying evidence time (FR-D05), for the on-time rate. */
  evidenceAt?: string | null;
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

// ------------------------------------------------------------------ calendars

export type CalendarTask = Omit<TaskItem, 'status' | 'evidenceAt'>;

export interface CalendarCell { status: SubmissionStatus; evidenceAt: string | null }

/** Teacher view: one class, one week, every student × task status (FR-I01). */
export interface ClassCalendar {
  classId: string;
  className: string;
  weekStart: string;
  theme: string | null;
  tasks: CalendarTask[];
  rows: { studentId: string; name: string; byTask: Record<string, CalendarCell> }[];
}

// ------------------------------------------------------------------ student work (FR-D)

export interface SubmissionVersion { createdAt: string; wordCount: number | null; files: string[]; audioSeconds: number | null; isDraft: boolean; bodyText: string | null }

export interface GradeView { overall: number | null; criteria: Record<string, number> | null; comment: string | null }

/** Prompt attachment: an image in the task-media bucket (`path`, signed into `url` for display) or a link. */
export interface PromptMediaItem { type: 'image' | 'link'; url: string; path?: string }

export interface TaskDetail {
  task: TaskItem & { prompt: string; minWords: number | null; minAudioSeconds: number | null; promptMedia: PromptMediaItem[] };
  weekStart: string;
  submissionId: string | null;
  draftText: string;
  lateReason: LateReason | null;
  versions: SubmissionVersion[];
  grade: GradeView | null;
}

// ------------------------------------------------------------------ grading (FR-F)

export interface GradingItem {
  submissionId: string;
  studentName: string;
  classId: string;
  className: string;
  taskTitle: string;
  skill: 'writing' | 'speaking';
  taskDate: string;
  status: SubmissionStatus;
  evidenceAt: string | null;
}

export interface GradingSubmission {
  item: GradingItem;
  prompt: string;
  bodyText: string | null;
  wordCount: number | null;
  /** Signed URLs (or demo placeholders) of the latest version's files. */
  files: { name: string; url: string; kind: 'image' | 'audio' }[];
  audioSeconds: number | null;
  versionCount: number;
}

// ------------------------------------------------------------------ authoring (FR-C)

export interface TaskDraftInput {
  key: string;
  /** Set when editing a saved task (kept so edits of released tasks are logged, FR-C07). */
  id?: string;
  dayOffset: number; // 0 = Monday … 5 = Saturday
  skill: Skill;
  evidenceType: EvidenceType;
  title: string;
  prompt: string;
  estMinutes: number;
  dueTime: string; // 'HH:MM' on the task day
  minWords: number | null;
  minAudioSeconds: number | null;
}

export interface VocabInput { term: string; meaning: string; example: string }

export interface ChallengePayload {
  theme: string;
  vocab: VocabInput[];
  tasks: Omit<TaskDraftInput, 'key'>[];
}

export interface TemplateSummary { id: string; name: string; payload: ChallengePayload }

// ------------------------------------------------------------------ class management (FR-B, FR-J)

export interface StudentRecord {
  id: string;
  fullName: string;
  birthYear: number | null;
  email: string | null;
  phone: string | null;
  activated: boolean;
}

export interface GuardianRecord {
  linkId: string;
  guardianId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  relationship: string | null;
  consentAt: string | null;
}

export interface StudentProfile {
  student: StudentRecord;
  assessments: (AssessmentRow & { id: string; reading: number | null; listening: number | null; writing: number | null; speaking: number | null })[];
  notes: { id: string; body: string; createdAt: string }[];
  guardians: GuardianRecord[] | null; // null when the caller may not see guardian contacts (assistant)
}

export interface ClassInput { name: string; bandMin: number | null; bandMax: number | null; term: string | null }

// ------------------------------------------------------------------ weekly reports (FR-H04)

export interface ReportReviewRow {
  id: string;
  studentId: string;
  studentName: string;
  classNames: string[];
  weekStart: string;
  status: 'draft' | 'held' | 'approved' | 'sent';
  teacherNote: string | null;
  data: ReportData;
}

/** BR-11 alert for the teacher dashboard (FR-G04). Detail never reaches students or guardians. */
export interface AlertView {
  id: string;
  kind: 'consecutive_missed' | 'low_completion';
  studentId: string;
  studentName: string;
  className: string;
  /** consecutive_missed: { days: YYYY-MM-DD[] }; low_completion: { completed, assignable } */
  detail: { days?: string[]; completed?: number; assignable?: number };
  createdAt: string;
  digested: boolean;
}

// ------------------------------------------------------------------ web homework (FR-HW)

export type StoredMedia = { type: 'image'; path: string } | { type: 'link'; url: string };

export interface HomeworkInput {
  classIds: string[];
  taskDate: string;
  dueTime: string;
  skill: Skill;
  evidenceType: EvidenceType;
  title: string;
  prompt: string;
  promptMedia: StoredMedia[];
  estMinutes: number;
  minWords: number | null;
  minAudioSeconds: number | null;
  maxAttempts: number | null;
  answerReveal: AnswerReveal;
  releaseNow: boolean;
  theme: string | null;
  questions: Question[];
}

export type HomeworkPatch = Partial<Pick<HomeworkInput,
  'title' | 'prompt' | 'promptMedia' | 'estMinutes' | 'dueTime' | 'minWords' | 'maxAttempts' | 'answerReveal' | 'questions'>> & { confirmRescore?: boolean };

export interface HomeworkListItem {
  id: string;
  classId: string;
  className: string;
  title: string;
  skill: Skill;
  evidenceType: EvidenceType;
  taskDate: string;
  dueAt: string;
  released: boolean;
  questionCount: number;
  assigned: number;
  completed: number;
}

export interface StaffHomework {
  task: {
    id: string; classId: string; className: string; weekStart: string; taskDate: string; dueAt: string; cutoffAt: string;
    skill: Skill; evidenceType: EvidenceType; title: string; prompt: string; promptMedia: StoredMedia[]; estMinutes: number;
    minWords: number | null; maxAttempts: number | null; answerReveal: AnswerReveal; releasedAt: string | null;
  };
  questions: Question[];
}

export interface HomeworkResults {
  summary: { assigned: number; completed: number; completionPct: number | null; onTimePct: number | null; avgScorePct: number | null };
  students: {
    studentId: string; name: string; status: SubmissionStatus; evidenceAt: string | null; attempts: number;
    score: number | null; maxScore: number | null; pct: number | null; wordCount: number | null; fileCount: number;
  }[];
  questions: { id: string; attempted: number; correct: number; pct: number | null }[];
}

export interface QuizReviewItem {
  id: string; answered: boolean; correct: boolean; points: number; earned: number;
  key: number | number[] | string | string[] | null; explanation: string | null;
}

export interface StudentQuiz {
  task: { id: string; title: string; prompt: string; skill: Skill; taskDate: string; dueAt: string; estMinutes: number; maxAttempts: number | null; answerReveal: AnswerReveal };
  status: SubmissionStatus;
  questions: PublicQuestion[];
  attempts: { attemptNo: number; createdAt: string; score: number; maxScore: number; pct: number | null }[];
  attemptsLeft: number | null;
  canAttempt: boolean;
  lastAnswers: Record<string, Answer> | null;
  review: QuizReviewItem[] | null;
}

export interface QuizAttemptResult {
  status: SubmissionStatus; attemptNo: number; score: number; maxScore: number; pct: number | null;
  answered: number; total: number; attemptsLeft: number | null; review: QuizReviewItem[] | null;
}
