import { describe, expect, it } from 'vitest';
import {
  allowedEvidence, canSelfMark, canTransition, checkEvidence, classifySubmission, countWords,
  isCompleted, SUBMISSION_STATUSES, type SubmissionStatus,
} from './submission.ts';

const due = new Date('2026-12-07T16:59:00Z');      // Mon 23:59 +07
const cutoff = new Date('2026-12-13T05:00:00Z');   // Sun 12:00 +07
const at = (iso: string) => new Date(iso);

describe('BR-02 statuses', () => {
  it('has exactly the eight SRS statuses', () => {
    expect(SUBMISSION_STATUSES).toEqual(['not_started', 'in_progress', 'submitted', 'late', 'self_marked', 'graded', 'excused', 'missed']);
  });
  it('counts only submitted/late/self_marked/graded as completed', () => {
    const done = SUBMISSION_STATUSES.filter(isCompleted);
    expect(done).toEqual(['submitted', 'late', 'self_marked', 'graded']);
  });
  it('restricts transitions by actor', () => {
    expect(canTransition('student', 'not_started', 'submitted')).toBe(true);
    expect(canTransition('student', 'submitted', 'graded')).toBe(false);
    expect(canTransition('student', 'not_started', 'excused')).toBe(false);
    expect(canTransition('staff', 'submitted', 'graded')).toBe(true);
    expect(canTransition('staff', 'missed', 'excused')).toBe(true);
    expect(canTransition('system', 'in_progress', 'missed')).toBe(true);
    expect(canTransition('system', 'submitted', 'missed')).toBe(false);
    expect(canTransition('staff', 'graded', 'submitted')).toBe(false);
  });
});

describe('BR-05 classification', () => {
  const c = (now: string, current: SubmissionStatus = 'not_started', evidenceType: 'text_or_photo' | 'self_mark' = 'text_or_photo') =>
    classifySubmission({ current, evidenceType, now: at(now), dueAt: due, cutoffAt: cutoff });
  it('on or before due → submitted', () => {
    expect(c('2026-12-07T16:59:00Z')).toBe('submitted');
    expect(c('2026-12-07T10:00:00Z', 'in_progress')).toBe('submitted');
  });
  it('after due, before cutoff → late', () => {
    expect(c('2026-12-07T17:00:00Z')).toBe('late');
    expect(c('2026-12-13T04:59:59Z')).toBe('late');
  });
  it('at/after cutoff → missed', () => {
    expect(c('2026-12-13T05:00:00Z')).toBe('missed');
  });
  it('self-mark before cutoff → self_marked even after due', () => {
    expect(c('2026-12-10T00:00:00Z', 'not_started', 'self_mark')).toBe('self_marked');
  });
  it('FR-D05 resubmission keeps earlier status', () => {
    for (const s of ['submitted', 'late', 'self_marked', 'missed', 'graded', 'excused'] as const) {
      expect(c('2026-12-12T00:00:00Z', s)).toBe(s);
    }
  });
});

describe('BR-04 evidence', () => {
  it('maps skills to evidence types', () => {
    expect(allowedEvidence('writing')).toEqual(['text_or_photo']);
    expect(allowedEvidence('speaking')).toEqual(['audio']);
    expect(allowedEvidence('reading')).toEqual(['auto_graded']);
    expect(allowedEvidence('listening')).toEqual(['auto_graded']);
    expect(allowedEvidence('vocabulary')).toContain('self_mark');
    expect(allowedEvidence('self_study')).toContain('self_mark');
    expect(canSelfMark('self_mark')).toBe(true);
    expect(canSelfMark('audio')).toBe(false);
  });
  it('counts words', () => {
    expect(countWords('  Hello   world\nagain ')).toBe(3);
    expect(countWords('')).toBe(0);
    expect(countWords(null)).toBe(0);
  });
  it('checks writing', () => {
    const rule = { evidenceType: 'text_or_photo' as const, minWords: 3 };
    expect(checkEvidence(rule, { text: '' })).toEqual({ ok: false, reason: 'empty' });
    expect(checkEvidence(rule, { text: 'two words' })).toEqual({ ok: false, reason: 'min_words' });
    expect(checkEvidence(rule, { text: 'now three words' })).toEqual({ ok: true });
    expect(checkEvidence(rule, { photoCount: 2 })).toEqual({ ok: true });
    expect(checkEvidence(rule, { photoCount: 6 })).toEqual({ ok: false, reason: 'too_many_photos' });
    expect(checkEvidence({ evidenceType: 'text_or_photo' }, { text: 'one' })).toEqual({ ok: true });
  });
  it('checks speaking (default 30 s, max 5 min, 10 MB)', () => {
    const rule = { evidenceType: 'audio' as const };
    expect(checkEvidence(rule, {})).toEqual({ ok: false, reason: 'empty' });
    expect(checkEvidence(rule, { audioSeconds: 29 })).toEqual({ ok: false, reason: 'audio_too_short' });
    expect(checkEvidence(rule, { audioSeconds: 30 })).toEqual({ ok: true });
    expect(checkEvidence({ evidenceType: 'audio', minAudioSeconds: 60 }, { audioSeconds: 45 })).toEqual({ ok: false, reason: 'audio_too_short' });
    expect(checkEvidence(rule, { audioSeconds: 301 })).toEqual({ ok: false, reason: 'audio_too_long' });
    expect(checkEvidence(rule, { audioSeconds: 60, audioBytes: 11 * 1024 * 1024 })).toEqual({ ok: false, reason: 'audio_too_large' });
  });
  it('R/L need an auto-graded attempt; self-mark always passes', () => {
    expect(checkEvidence({ evidenceType: 'auto_graded' }, {})).toEqual({ ok: false, reason: 'attempt_required' });
    expect(checkEvidence({ evidenceType: 'auto_graded' }, { autoGradedAttemptSubmitted: true })).toEqual({ ok: true });
    expect(checkEvidence({ evidenceType: 'self_mark' }, {})).toEqual({ ok: true });
  });
});
