// FR-J01 band validation, FR-F02 / IELTS overall rounding, BR-07 progress.

export type Band = number;
export const BAND_SKILLS = ['reading', 'listening', 'writing', 'speaking'] as const;
export type BandSkill = (typeof BAND_SKILLS)[number];

/** 0–9 in steps of 0.5. */
export function isValidBand(v: unknown): v is Band {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 9 && Number.isInteger(v * 2);
}

/**
 * IELTS rounding of an average to the nearest half band:
 * fraction < .25 → down; .25 ≤ fraction < .75 → .5; ≥ .75 → next whole band.
 * (Assumption: the same rule is used for the W/S criteria overall — confirm with the teacher.)
 */
export function roundIelts(avg: number): Band {
  const eps = 1e-9;
  const whole = Math.floor(avg + eps);
  const frac = avg - whole;
  if (frac + eps < 0.25) return whole;
  if (frac + eps < 0.75) return whole + 0.5;
  return whole + 1;
}

export function overallOf(values: readonly Band[]): Band {
  if (values.length === 0) throw new Error('no bands');
  for (const v of values) if (!isValidBand(v)) throw new Error(`invalid band ${v}`);
  return roundIelts(values.reduce((a, b) => a + b, 0) / values.length);
}

export const WRITING_CRITERIA = ['TA', 'CC', 'LR', 'GRA'] as const; // TA = Task Achievement / Task Response
export const SPEAKING_CRITERIA = ['FC', 'LR', 'GRA', 'P'] as const;

/** FR-F02: overall from the 4 criteria; null criteria = comment-only grading. */
export function criteriaOverall(skill: 'writing' | 'speaking', criteria: Record<string, Band> | null): Band | null {
  if (!criteria) return null;
  const keys = skill === 'writing' ? WRITING_CRITERIA : SPEAKING_CRITERIA;
  const vals = keys.map((k) => criteria[k]);
  if (vals.some((v) => v === undefined)) throw new Error(`missing ${skill} criterion`);
  return overallOf(vals as Band[]);
}

export interface AssessmentRow {
  kind: 'baseline' | 'mock' | 'real_exam';
  takenOn: string; // YYYY-MM-DD
  overall?: Band | null;
  reading?: Band | null;
  listening?: Band | null;
  writing?: Band | null;
  speaking?: Band | null;
}

export type ProgressField = 'overall' | BandSkill;
export type Progress = Record<ProgressField, number | null>;

/**
 * BR-07: latest band − baseline per skill and overall. Returns null when there is no baseline
 * (UI hides progress and prompts the teacher). A field is null if either side is missing.
 */
export function progressOf(rows: readonly AssessmentRow[]): { baseline: AssessmentRow; latest: AssessmentRow; delta: Progress } | null {
  const sorted = [...rows].sort((a, b) => a.takenOn.localeCompare(b.takenOn));
  const baseline = [...sorted].reverse().find((r) => r.kind === 'baseline');
  if (!baseline) return null;
  const latest = sorted[sorted.length - 1];
  const fields: ProgressField[] = ['overall', ...BAND_SKILLS];
  const delta = Object.fromEntries(
    fields.map((f) => {
      const a = baseline[f], b = latest[f];
      return [f, a == null || b == null ? null : Math.round((b - a) * 2) / 2];
    }),
  ) as Progress;
  return { baseline, latest, delta };
}
