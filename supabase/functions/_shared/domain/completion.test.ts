import { describe, expect, it } from 'vitest';
import { completionStats, pct } from './completion.ts';

const due = new Date('2026-12-07T16:59:00Z');
const before = new Date('2026-12-07T10:00:00Z');
const after = new Date('2026-12-08T10:00:00Z');

describe('BR-03 completion', () => {
  it('uses (submitted+late+self_marked+graded) / (assigned − excused), rounded', () => {
    const s = completionStats([
      { status: 'submitted', evidenceAt: before, dueAt: due },
      { status: 'late', evidenceAt: after, dueAt: due },
      { status: 'self_marked', evidenceAt: before, dueAt: due },
      { status: 'graded', evidenceAt: after, dueAt: due },
      { status: 'missed', dueAt: due },
      { status: 'not_started', dueAt: due },
      { status: 'in_progress', dueAt: due },
      { status: 'excused', dueAt: due },
    ]);
    expect(s).toEqual({ assigned: 8, excused: 1, completed: 4, onTime: 2, completionPct: 57, onTimePct: 29 });
  });
  it('returns null when nothing is assignable', () => {
    expect(completionStats([{ status: 'excused', dueAt: due }]).completionPct).toBeNull();
    expect(completionStats([]).completionPct).toBeNull();
  });
  it('rounds half up', () => {
    expect(pct(1, 8)).toBe(13); // 12.5
    expect(pct(2, 3)).toBe(67);
    expect(pct(0, 0)).toBeNull();
  });
  it('treats completed work without evidence time as not on time', () => {
    expect(completionStats([{ status: 'graded', evidenceAt: null, dueAt: due }]).onTime).toBe(0);
  });
});
