// Web homework screens (FR-HW) in demo mode: teacher assigns a quiz, sees results; student answers and is scored.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '../lib/auth.tsx';
import { demoListHomework } from '../lib/demoHomework.ts';
import { currentWeek } from '../lib/dates.ts';
import HomeworkDetail from './HomeworkDetail.tsx';
import HomeworkEditor from './HomeworkEditor.tsx';
import HomeworkList from './HomeworkList.tsx';
import StudentTask from './StudentTask.tsx';

function at(path: string, routes: { pattern: string; el: ReactNode }[], role: 'owner' | 'student' = 'owner') {
  localStorage.setItem('teachsecops.demoRole', role);
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          {routes.map((r) => <Route key={r.pattern} path={r.pattern} element={r.el} />)}
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

// By title: other tests in this file add homework to the same in-memory store.
const seeded = () => demoListHomework(currentWeek().weekStart).find((h) => h.classId === 'c1' && h.title === 'Reading quiz: City buses')!;

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('teacher homework', () => {
  it('lists the week’s homework with done/assigned and a button to assign', async () => {
    at('/teacher/homework', [{ pattern: '/teacher/homework', el: <HomeworkList /> }]);
    expect(await screen.findAllByText('Reading quiz: City buses')).not.toHaveLength(0);
    expect(screen.getAllByText(/Trắc nghiệm · 5 câu/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /Giao bài tập/ }).length).toBeGreaterThan(0);
  });

  it('builds a quiz, refuses it until the key is set, then assigns it and opens the results', async () => {
    at('/teacher/homework/new', [
      { pattern: '/teacher/homework/new', el: <HomeworkEditor /> },
      { pattern: '/teacher/homework/:id', el: <HomeworkDetail /> },
    ]);
    fireEvent.change(await screen.findByLabelText('Tên nhiệm vụ'), { target: { value: 'Grammar check' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Trắc nghiệm 1 đáp án' }));
    fireEvent.click(screen.getByRole('button', { name: /Giao bài/ }));
    expect(await screen.findByText('Nhập nội dung câu hỏi.')).toBeInTheDocument();

    const q = screen.getByRole('group', { name: 'Câu 1' });
    fireEvent.change(within(q).getByLabelText('Câu hỏi'), { target: { value: 'She ___ to school every day.' } });
    ['go', 'goes', 'going', 'gone'].forEach((o, i) => fireEvent.change(within(q).getByLabelText(`Lựa chọn ${'ABCD'[i]}`), { target: { value: o } }));
    fireEvent.click(within(q).getByLabelText(/Đáp án B là đúng/));

    // Preview shows the student view without the key.
    fireEvent.click(screen.getByRole('button', { name: 'Xem như học viên' }));
    expect(screen.getByText('She ___ to school every day.')).toBeInTheDocument();
    expect(screen.queryByText('Đáp án đúng')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Giao bài/ }));
    expect(await screen.findByText(/Đã giao bài/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Grammar check' })).toBeInTheDocument();
    expect(screen.getByText('Tỉ lệ đúng từng câu')).toBeInTheDocument();
  });

  it('shows per-student status with text labels and per-question correct rate', async () => {
    const h = seeded();
    at(`/teacher/homework/${h.id}`, [{ pattern: '/teacher/homework/:id', el: <HomeworkDetail /> }]);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row').length).toBe(1 + 5);
    expect(screen.getByText('Điểm trung bình')).toBeInTheDocument();
    expect(screen.getAllByText(/đúng \(\d+%\)/).length).toBe(5);
  });
});

describe('student quiz', () => {
  it('answers, warns about blanks, submits and shows the score; keys only after the last attempt', async () => {
    const h = seeded();
    at(`/task/${h.id}`, [{ pattern: '/task/:id', el: <StudentTask /> }], 'student');
    const q1 = await screen.findByRole('group', { name: /Câu 1/ });
    expect(screen.queryByText('Đáp án đúng')).not.toBeInTheDocument();
    fireEvent.click(within(q1).getByLabelText(/To explain why bus use grew/));
    expect(screen.getByText('Đã trả lời 1/5 câu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    expect(await screen.findByText(/Bạn còn 4 câu chưa trả lời/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Vẫn nộp bài' }));
    expect(await screen.findByText('1/6 điểm')).toBeInTheDocument();
    expect(screen.getByText('Còn 1 lần làm bài.')).toBeInTheDocument();
    expect(screen.queryByText('Xem lại bài làm')).not.toBeInTheDocument();

    // Second (last) attempt: answers come back pre-filled; after it the review with keys appears.
    fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
    const q5 = await screen.findByRole('group', { name: /Câu 5/ });
    fireEvent.change(within(q5).getByRole('textbox'), { target: { value: ' 35 Percent ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Vẫn nộp bài' }));
    await waitFor(() => expect(screen.getByText('2/6 điểm')).toBeInTheDocument());
    expect(screen.getByText('Xem lại bài làm')).toBeInTheDocument();
    expect(screen.getAllByText('Đúng').length).toBe(2);
    expect(screen.getAllByText(/Đáp án:/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Làm lại' })).not.toBeInTheDocument();
  });
});
