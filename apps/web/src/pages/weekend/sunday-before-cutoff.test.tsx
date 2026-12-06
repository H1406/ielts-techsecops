// Sunday 00:12 (tenant time), before the 12:00 cutoff: no tasks on Sunday (BR-01), work after its due time is late
// (BR-05). This is the moment the CI run of 2026-12-05 17:12 UTC failed on; the clock is set before seeding.
import { vi } from 'vitest';
vi.hoisted(() => { vi.setSystemTime(new Date('2026-12-05T17:12:00Z')); });

import { addDays, isoDowOf } from '@domain/mod.ts';
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { currentWeek } from '../../lib/dates.ts';
import { demoStudentWeek } from '../../lib/demo.ts';
import { demoCreateHomework, demoListHomework } from '../../lib/demoHomework.ts';
import { renderAt } from '../../test-utils.tsx';
import HomeworkDetail from '../HomeworkDetail.tsx';
import StudentTask from '../StudentTask.tsx';

const quiz = () => demoListHomework(currentWeek().weekStart).find((h) => h.classId === 'c1' && h.title === 'Reading quiz: City buses')!;

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('Sunday before the cutoff', () => {
  it('seeds the quiz on Saturday, never on Sunday (BR-01)', () => {
    const { today, weekStart } = currentWeek();
    expect(isoDowOf(today)).toBe(7);
    expect(quiz().taskDate).toBe(addDays(weekStart, 5));
  });

  it('teacher results show the seeded quiz even when Monday homework sorts first', async () => {
    const { weekStart } = currentWeek();
    demoCreateHomework({
      classIds: ['c1'], taskDate: weekStart, dueTime: '23:59', skill: 'reading', evidenceType: 'auto_graded', title: 'Grammar check',
      estMinutes: 5, minWords: null, minAudioSeconds: null, maxAttempts: 1, answerReveal: 'after_due', releaseNow: true, theme: null,
      promptMedia: [], prompt: '', questions: [{ id: 'g1', kind: 'single', prompt: 'She ___ to school.', options: ['go', 'goes'], answer: 1, points: 1 }],
    });
    renderAt(`/teacher/homework/${quiz().id}`, [{ pattern: '/teacher/homework/:id', el: <HomeworkDetail /> }]);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 5);
    expect(screen.getAllByText(/đúng \(\d+%\)/)).toHaveLength(5);
  });

  it('writing submitted after its due time but before the cutoff is late (BR-05)', async () => {
    const task = demoStudentWeek(currentWeek().weekStart).tasks.find((x) => x.title.startsWith('Writing Task 1'))!;
    renderAt(`/task/${task.id}`, [{ pattern: '/task/:id', el: <StudentTask /> }], 'student');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Bài làm của bạn' }), { target: { value: Array.from({ length: 160 }, (_, i) => `w${i}`).join(' ') } });
    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu bài nộp. Trạng thái: Nộp trễ.');
  });
});
