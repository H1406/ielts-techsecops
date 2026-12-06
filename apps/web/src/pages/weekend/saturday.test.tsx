// Saturday 17:00 (tenant time): last task day of the week (BR-01). The clock is set before the demo store is seeded.
import { vi } from 'vitest';
vi.hoisted(() => { vi.setSystemTime(new Date('2026-12-05T10:00:00Z')); });

import { addDays } from '@domain/mod.ts';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { currentWeek } from '../../lib/dates.ts';
import { demoListHomework } from '../../lib/demoHomework.ts';
import { renderAt } from '../../test-utils.tsx';
import TeacherDashboard from '../TeacherDashboard.tsx';

beforeEach(() => localStorage.clear());

describe('Saturday', () => {
  it('seeds today’s quiz on Saturday', () => {
    const { today, weekStart } = currentWeek();
    expect(today).toBe(addDays(weekStart, 5));
    expect(demoListHomework(weekStart).find((h) => h.classId === 'c1' && h.title === 'Reading quiz: City buses')?.taskDate).toBe(today);
  });

  it('lists each alert once in the alerts card even when the student also missed yesterday (FR-G04)', async () => {
    renderAt('/teacher', [{ pattern: '/teacher', el: <TeacherDashboard /> }]);
    const alerts = within((await screen.findByRole('heading', { name: 'Cảnh báo' })).closest('section')!);
    expect(alerts.getAllByRole('link', { name: 'Đỗ Gia Huy' })).toHaveLength(1);
    expect(alerts.getByRole('link', { name: 'Đỗ Gia Huy' })).toHaveAttribute('href', '/teacher/students/c1-s3');
  });
});
