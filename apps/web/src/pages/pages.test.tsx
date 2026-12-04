// Smoke tests: every basic view renders with demo data (no Supabase env in tests → demo mode).
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import ClassDetail from './ClassDetail.tsx';
import ClassesList from './ClassesList.tsx';
import GuardianReport from './GuardianReport.tsx';
import Login from './Login.tsx';
import StudentToday from './StudentToday.tsx';
import TeacherDashboard from './TeacherDashboard.tsx';
import { AuthProvider } from '../lib/auth.tsx';

const at = (path: string, el: React.ReactNode, pattern = path) =>
  render(<AuthProvider><MemoryRouter initialEntries={[path]}><Routes><Route path={pattern} element={el} /></Routes></MemoryRouter></AuthProvider>);

describe('views (demo mode)', () => {
  it('login offers demo roles', async () => {
    at('/login', <Login />);
    expect(await screen.findByText('Vào vai giáo viên')).toBeInTheDocument();
  });
  it('teacher dashboard shows class grid with labelled statuses', async () => {
    localStorage.setItem('teachsecops.demoRole', 'owner'); // the alert list needs alert.read
    at('/teacher', <TeacherDashboard />);
    expect(await screen.findByText('Tổng quan tuần')).toBeInTheDocument();
    expect(screen.getByText('Đỗ Gia Huy', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getAllByRole('table').length).toBe(2);
  });
  it('classes list and detail', async () => {
    at('/teacher/classes', <ClassesList />);
    expect(await screen.findByText('IELTS 5.5 → 6.5 (T3–T5)')).toBeInTheDocument();
  });
  it('class detail prompts for missing baseline (BR-07)', async () => {
    at('/teacher/classes/c1', <ClassDetail />, '/teacher/classes/:id');
    expect(await screen.findByText('Chưa có baseline')).toBeInTheDocument();
    expect(screen.getByText('Chủ đề: Environment & Transport')).toBeInTheDocument();
  });
  it('student today shows tasks and only offers the tick on self-mark tasks (BR-04)', async () => {
    at('/today', <StudentToday />);
    expect(await screen.findByText('Chào Minh!')).toBeInTheDocument();
    for (const btn of screen.queryAllByText('Đánh dấu đã làm')) {
      expect(btn.closest('article')?.textContent).toMatch(/Từ vựng|Tự học/);
    }
  });
  it('guardian report via #token', async () => {
    window.location.hash = '#demo';
    at('/r', <GuardianReport />);
    expect(await screen.findByText('Học viên: Nguyễn Văn Minh')).toBeInTheDocument();
    expect(screen.getAllByText('83%').length).toBeGreaterThan(0);
  });
  it('guardian report rejects unknown token', async () => {
    window.location.hash = '#nope';
    at('/r', <GuardianReport />);
    expect(await screen.findByRole('alert')).toHaveTextContent('không hợp lệ');
  });
});
