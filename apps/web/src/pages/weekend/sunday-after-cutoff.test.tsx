// Sunday 13:30 (tenant time), after the 12:00 cutoff: open work is missed and a late submission is practice only;
// frozen weekly figures do not change (BR-05). The clock is set before the demo store is seeded.
import { vi } from 'vitest';
vi.hoisted(() => { vi.setSystemTime(new Date('2026-12-06T06:30:00Z')); });

import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { currentWeek } from '../../lib/dates.ts';
import { demoStudentWeek } from '../../lib/demo.ts';
import { renderAt } from '../../test-utils.tsx';
import StudentTask from '../StudentTask.tsx';

beforeEach(() => localStorage.clear());

describe('Sunday after the cutoff', () => {
  it('nothing in the closed week is left not started or in progress', () => {
    const statuses = demoStudentWeek(currentWeek().weekStart).tasks.map((t) => t.status);
    expect(statuses).not.toContain('not_started');
    expect(statuses).not.toContain('in_progress');
  });

  it('a submission after the cutoff is saved for practice only (BR-05)', async () => {
    const task = demoStudentWeek(currentWeek().weekStart).tasks.find((x) => x.title.startsWith('Writing Task 1'))!;
    expect(task.status).toBe('missed');
    renderAt(`/task/${task.id}`, [{ pattern: '/task/:id', el: <StudentTask /> }], 'student');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Bài làm của bạn' }), { target: { value: Array.from({ length: 160 }, (_, i) => `w${i}`).join(' ') } });
    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Bài nộp sau mốc chốt không tính vào tuần.');
  });
});
