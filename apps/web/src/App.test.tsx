import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusChip } from './components/StatusChip.tsx';
import vi from './i18n/locales/vi.json';
import { SUBMISSION_STATUSES } from '@domain/mod.ts';

describe('StatusChip (NFR-U04: never colour-only)', () => {
  it('renders a text label for every BR-02 status', () => {
    for (const s of SUBMISSION_STATUSES) {
      const { unmount } = render(<StatusChip status={s} />);
      expect(screen.getByText(vi.status[s])).toBeInTheDocument();
      unmount();
    }
  });
  it('compact chips still expose an accessible label', () => {
    render(<StatusChip status="late" compact />);
    expect(screen.getByLabelText('Nộp trễ')).toBeInTheDocument();
  });
});

describe('i18n (NFR-L01)', () => {
  it('has a Vietnamese label for every status and skill', () => {
    expect(Object.keys(vi.status).sort()).toEqual([...SUBMISSION_STATUSES].sort());
    expect(Object.keys(vi.skill).sort()).toEqual(['listening', 'reading', 'self_study', 'speaking', 'vocabulary', 'writing']);
  });
});
