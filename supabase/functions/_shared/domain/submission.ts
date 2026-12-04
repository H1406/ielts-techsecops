// BR-02 statuses, BR-04 evidence rules, BR-05 classification, FR-D05 resubmission.
// The SQL function app.classify_submission mirrors classifySubmission(); keep them identical.

export const SUBMISSION_STATUSES = [
  'not_started', 'in_progress', 'submitted', 'late', 'self_marked', 'graded', 'excused', 'missed',
] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const SKILLS = ['reading', 'listening', 'writing', 'speaking', 'vocabulary', 'self_study'] as const;
export type Skill = (typeof SKILLS)[number];

export const EVIDENCE_TYPES = ['text_or_photo', 'audio', 'auto_graded', 'self_mark'] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

/** BR-03 numerator statuses. */
export const COMPLETED_STATUSES: ReadonlySet<SubmissionStatus> = new Set(['submitted', 'late', 'self_marked', 'graded']);

export const isCompleted = (s: SubmissionStatus) => COMPLETED_STATUSES.has(s);

/** BR-04: which evidence types a skill may use. Self-mark only for vocabulary / self-study. */
export function allowedEvidence(skill: Skill): EvidenceType[] {
  switch (skill) {
    case 'writing': return ['text_or_photo'];
    case 'speaking': return ['audio'];
    case 'reading':
    case 'listening': return ['auto_graded'];
    case 'vocabulary':
    case 'self_study': return ['self_mark', 'text_or_photo', 'audio', 'auto_graded'];
  }
}

export const canSelfMark = (evidence: EvidenceType) => evidence === 'self_mark';

export function countWords(text: string | null | undefined): number {
  const t = (text ?? '').trim();
  return t === '' ? 0 : t.split(/\s+/u).length;
}

export interface EvidenceRule {
  evidenceType: EvidenceType;
  minWords?: number | null;
  minAudioSeconds?: number | null;
}

export interface Evidence {
  text?: string | null;
  photoCount?: number;
  audioSeconds?: number | null;
  audioBytes?: number | null;
  autoGradedAttemptSubmitted?: boolean;
}

export type EvidenceCheck =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'min_words' | 'too_many_photos' | 'audio_too_short' | 'audio_too_long' | 'audio_too_large' | 'attempt_required' };

export const LIMITS_EVIDENCE = {
  maxPhotos: 5,              // FR-D02
  maxPhotoBytes: 2 * 1024 * 1024,
  maxAudioSeconds: 5 * 60,   // FR-D03
  maxAudioBytes: 10 * 1024 * 1024,
} as const;

/** BR-04: does this evidence complete the task? A manual tick never completes W/S/R/L. */
export function checkEvidence(rule: EvidenceRule, ev: Evidence, defaultMinAudioSeconds = 30): EvidenceCheck {
  switch (rule.evidenceType) {
    case 'self_mark':
      return { ok: true };
    case 'text_or_photo': {
      const photos = ev.photoCount ?? 0;
      if (photos > LIMITS_EVIDENCE.maxPhotos) return { ok: false, reason: 'too_many_photos' };
      if (photos > 0) return { ok: true };
      const words = countWords(ev.text);
      if (words === 0) return { ok: false, reason: 'empty' };
      if (rule.minWords && words < rule.minWords) return { ok: false, reason: 'min_words' };
      return { ok: true };
    }
    case 'audio': {
      const secs = ev.audioSeconds ?? 0;
      if (secs <= 0) return { ok: false, reason: 'empty' };
      if (secs < (rule.minAudioSeconds ?? defaultMinAudioSeconds)) return { ok: false, reason: 'audio_too_short' };
      if (secs > LIMITS_EVIDENCE.maxAudioSeconds) return { ok: false, reason: 'audio_too_long' };
      if ((ev.audioBytes ?? 0) > LIMITS_EVIDENCE.maxAudioBytes) return { ok: false, reason: 'audio_too_large' };
      return { ok: true };
    }
    case 'auto_graded':
      return ev.autoGradedAttemptSubmitted ? { ok: true } : { ok: false, reason: 'attempt_required' };
  }
}

export interface ClassifyInput {
  current: SubmissionStatus;
  evidenceType: EvidenceType;
  now: Date;
  dueAt: Date;
  cutoffAt: Date;
}

/**
 * BR-05 + FR-D05: status after a qualifying submission at `now`.
 * - Resubmissions keep the earlier status (on-time stays on-time).
 * - At/after cutoff → missed (practice only; frozen week unaffected).
 */
export function classifySubmission({ current, evidenceType, now, dueAt, cutoffAt }: ClassifyInput): SubmissionStatus {
  if (['submitted', 'late', 'self_marked', 'missed', 'graded', 'excused'].includes(current)) return current;
  if (now.getTime() >= cutoffAt.getTime()) return 'missed';
  if (evidenceType === 'self_mark') return 'self_marked';
  if (now.getTime() <= dueAt.getTime()) return 'submitted';
  return 'late';
}

export type Actor = 'student' | 'staff' | 'system';

/** BR-02 transition table: which actor may move a submission from → to. */
const TRANSITIONS: Record<Actor, Partial<Record<SubmissionStatus, SubmissionStatus[]>>> = {
  student: {
    not_started: ['in_progress', 'submitted', 'late', 'self_marked'],
    in_progress: ['submitted', 'late', 'self_marked'],
  },
  staff: {
    not_started: ['excused'],
    in_progress: ['excused'],
    submitted: ['graded', 'excused'],
    late: ['graded', 'excused'],
    self_marked: ['excused'],
    missed: ['excused'],
    excused: ['not_started'],
  },
  system: {
    not_started: ['missed'],
    in_progress: ['missed'],
  },
};

export function canTransition(actor: Actor, from: SubmissionStatus, to: SubmissionStatus): boolean {
  return TRANSITIONS[actor][from]?.includes(to) ?? false;
}

/** FR-D06: one-tap reasons for late/missed work (hidden from guardians, FR-I03). Mirrors the SQL CHECK. */
export const LATE_REASONS = ['busy_exam', 'forgot', 'too_hard', 'unclear', 'network_device', 'other'] as const;
export type LateReason = (typeof LATE_REASONS)[number];
