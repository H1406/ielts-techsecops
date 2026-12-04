import { describe, expect, it } from 'vitest';
import { criteriaOverall, isValidBand, overallOf, progressOf, roundIelts } from './bands.ts';

describe('bands (FR-J01, FR-F02, BR-07)', () => {
  it('validates 0–9 step 0.5', () => {
    for (const ok of [0, 0.5, 6, 6.5, 9]) expect(isValidBand(ok)).toBe(true);
    for (const bad of [-0.5, 9.5, 6.25, NaN, '6', null]) expect(isValidBand(bad)).toBe(false);
  });
  it('rounds like IELTS overall', () => {
    expect(roundIelts(6.125)).toBe(6);
    expect(roundIelts(6.25)).toBe(6.5);
    expect(roundIelts(6.625)).toBe(6.5);
    expect(roundIelts(6.75)).toBe(7);
    expect(roundIelts(6.875)).toBe(7);
    expect(overallOf([6.5, 6.5, 5, 7])).toBe(6.5); // 6.25 → 6.5
    expect(overallOf([4, 3.5, 4, 4])).toBe(4);    // 3.875 → 4
    expect(() => overallOf([])).toThrow();
    expect(() => overallOf([6.3])).toThrow();
  });
  it('computes criteria overall or null for comment-only', () => {
    expect(criteriaOverall('writing', { TA: 6, CC: 6, LR: 6.5, GRA: 5.5 })).toBe(6);
    expect(criteriaOverall('speaking', { FC: 7, LR: 6.5, GRA: 6.5, P: 7 })).toBe(7); // 6.75 → 7
    expect(criteriaOverall('writing', null)).toBeNull();
    expect(() => criteriaOverall('writing', { TA: 6 })).toThrow();
  });
  it('progress = latest − baseline; hidden without baseline', () => {
    expect(progressOf([{ kind: 'mock', takenOn: '2026-12-01', overall: 6 }])).toBeNull();
    const p = progressOf([
      { kind: 'mock', takenOn: '2027-01-20', overall: 6.5, reading: 7, writing: null },
      { kind: 'baseline', takenOn: '2026-11-30', overall: 5.5, reading: 6, writing: 5 },
    ]);
    expect(p?.delta).toEqual({ overall: 1, reading: 1, listening: null, writing: null, speaking: null });
    expect(p?.latest.takenOn).toBe('2027-01-20');
  });
});
