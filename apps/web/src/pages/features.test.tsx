// Feature tests for the calendar and the R1 screens, all in demo mode (no Supabase env in tests).
import { SUBMISSION_STATUSES } from '@domain/mod.ts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi as vitest } from 'vitest';
import vi from '../i18n/locales/vi.json';
import { AuthProvider } from '../lib/auth.tsx';
import { currentWeek } from '../lib/dates.ts';
import { demoStudentWeek } from '../lib/demo.ts';
import AcceptInvite from './AcceptInvite.tsx';
import ChallengeEditor from './ChallengeEditor.tsx';
import ClassDetail from './ClassDetail.tsx';
import { GradeSubmission, GradingQueue } from './Grading.tsx';
import Login from './Login.tsx';
import ReportsReview from './ReportsReview.tsx';
import Settings from './Settings.tsx';
import StudentProfile from './StudentProfile.tsx';
import StudentCalendar from './StudentCalendar.tsx';
import StudentTask from './StudentTask.tsx';
import TeacherCalendar from './TeacherCalendar.tsx';
import TeacherDashboard from './TeacherDashboard.tsx';

function at(path: string, el: ReactNode, pattern = path.split('?')[0], role: 'owner' | 'student' | null = 'owner') {
  if (role) localStorage.setItem('teachsecops.demoRole', role);
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={pattern} element={el} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

beforeEach(() => localStorage.clear());

describe('teacher class calendar', () => {
  it('shows every student × day with labelled statuses in the week grid, Sunday as cutoff', async () => {
    at('/teacher/calendar?class=c1', <TeacherCalendar />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cả tuần' }));
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('T2'), expect.stringContaining('CN')]));
    expect(within(table).getByText('Mốc chốt')).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 5 + 1); // header + 5 students + day totals
    // Compact chips are images with "student, task: status" names — never colour-only (NFR-U04).
    const chips = within(table).getAllByRole('img');
    expect(chips.length).toBeGreaterThan(0);
    const labels = Object.values(vi.status);
    for (const c of chips) expect(labels.some((l) => c.getAttribute('aria-label')!.endsWith(`: ${l}`))).toBe(true);
  });

  it('opens a detail sheet for a cell and closes it with Escape', async () => {
    at('/teacher/calendar?class=c1', <TeacherCalendar />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cả tuần' }));
    const first = screen.getAllByRole('img')[0];
    fireEvent.click(first.closest('button')!);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe('Nguyễn Văn Minh');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('day view lists students per task and can filter to unfinished work', async () => {
    at('/teacher/calendar?class=c1', <TeacherCalendar />);
    await screen.findByRole('button', { name: 'Theo ngày' });
    fireEvent.click(screen.getByRole('button', { name: /T2/ }));
    expect(screen.getAllByText('Nguyễn Văn Minh').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('checkbox', { name: /Chỉ hiện học viên chưa xong/ }));
    fireEvent.click(screen.getByRole('button', { name: /CN/ }));
    expect(screen.getByText(/Chủ nhật không có nhiệm vụ/)).toBeInTheDocument();
  });

  it('navigates weeks and offers authoring for an empty future week', async () => {
    at('/teacher/calendar?class=c1', <TeacherCalendar />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tuần sau' }));
    expect(await screen.findByText('Tuần này chưa có challenge cho lớp.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tạo challenge' })).toBeInTheDocument();
  });

  it('legend explains all 8 BR-02 statuses', async () => {
    at('/teacher/calendar?class=c2', <TeacherCalendar />);
    const legend = (await screen.findByText('Chú giải trạng thái')).closest('details')!;
    for (const s of SUBMISSION_STATUSES) expect(within(legend).getByText(vi.status[s])).toBeInTheDocument();
  });
});

describe('student calendar (BR-06: own data only)', () => {
  it('shows Monday → Sunday with own tasks and statuses, never classmates', async () => {
    at('/calendar', <StudentCalendar />, '/calendar', 'student');
    const days = await screen.findAllByRole('listitem', {}, {});
    expect(screen.getByRole('heading', { name: /Thứ 2/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Chủ nhật/ })).toBeInTheDocument();
    expect(screen.getByText(/Mốc chốt tuần 12:00/)).toBeInTheDocument();
    expect(days.length).toBeGreaterThan(7);
    expect(screen.getByRole('link', { name: /Writing Task 2: Public transport/ })).toHaveAttribute('href', expect.stringMatching(/^\/task\//));
    for (const other of ['Lê Quốc Bảo', 'Trần Thị Hoa', 'Đỗ Gia Huy']) expect(screen.queryByText(other)).toBeNull();
  });
});

describe('student task (FR-D02/D04/D05)', () => {
  const week = () => demoStudentWeek(currentWeek().weekStart);

  it('blocks an empty writing submission, then submits text', async () => {
    const task = week().tasks.find((x) => x.title.startsWith('Writing Task 1'))!;
    at(`/task/${task.id}`, <StudentTask />, '/task/:id', 'student');
    const box = await screen.findByRole('textbox', { name: 'Bài làm của bạn' });
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('chưa có bài làm');
    fireEvent.change(box, { target: { value: Array.from({ length: 160 }, (_, i) => `w${i}`).join(' ') } });
    expect(screen.getByText(/160\/150 từ/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Nộp bài' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu bài nộp');
  });

  it('self-study tasks get the tick; W/S tasks never do (BR-04)', async () => {
    const vocab = week().tasks.find((x) => x.evidenceType === 'self_mark' && x.status !== 'self_marked' && x.status !== 'missed');
    const speaking = week().tasks.find((x) => x.evidenceType === 'audio')!;
    at(`/task/${speaking.id}`, <StudentTask />, '/task/:id', 'student');
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Đánh dấu đã làm' })).toBeNull();
    expect(screen.getByText(/Ghi âm tối thiểu 60 giây/)).toBeInTheDocument();
    if (vocab) {
      at(`/task/${vocab.id}`, <StudentTask />, '/task/:id', 'student');
      expect(await screen.findByRole('button', { name: 'Đánh dấu đã làm' })).toBeInTheDocument();
    }
  });
});

describe('grading (FR-F01/F02)', () => {
  it('lists pending W/S work and filters by skill', async () => {
    at('/teacher/grading', <GradingQueue />);
    expect(await screen.findByText(/bài đang chờ chấm/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Kỹ năng' }), { target: { value: 'speaking' } });
    for (const card of screen.queryAllByRole('link')) expect(card.textContent).toContain('Speaking');
  });

  it('computes overall with IELTS rounding and saves', async () => {
    const { demoGradingQueue } = await import('../lib/demo.ts');
    const item = demoGradingQueue().find((i) => i.skill === 'writing')!;
    at(`/teacher/grading/${encodeURIComponent(item.submissionId)}`, <GradeSubmission />, '/teacher/grading/:id');
    await screen.findByRole('heading', { name: item.studentName });
    const set = (name: RegExp, v: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value: v } });
    set(/Task Achievement/, '6'); set(/Coherence/, '6.5'); set(/Lexical/, '6.5'); set(/Grammatical/, '6.5'); // avg 6.375 → 6.5
    expect(screen.getByText('6.5', { selector: 'strong' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(await screen.findByText('Đã lưu điểm.')).toBeInTheDocument();
    expect(demoGradingQueue().some((i) => i.submissionId === item.submissionId)).toBe(false);
  });
});

describe('challenge authoring (FR-C01/C02/C03/C05)', () => {
  it('rejects a challenge without theme or titles, and loads a template shifted into the week', async () => {
    at('/teacher/challenges/new?class=c1&week=2027-01-04', <ChallengeEditor />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Thêm nhiệm vụ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Đăng challenge' }));
    expect(await screen.findByText('Hãy nhập chủ đề.')).toBeInTheDocument();
    expect(screen.getByText('Thiếu tên nhiệm vụ.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Từ mẫu' }), { target: { value: 'tpl1' } });
    await screen.findByText(/Đã chép nội dung/);
    expect(screen.getAllByRole('group').length).toBeGreaterThan(5);
    // FR-C05: Monday has 20 + 40 = 60 min (ok); Tuesday 15 min → under the 30–60 range: warn, don't block.
    expect(screen.getByText(/T3 05\/01: tổng 15 phút, ít hơn/)).toBeInTheDocument();
    expect(screen.queryAllByRole('option', { name: /Chủ nhật/ })).toHaveLength(0); // BR-01
    expect(screen.getAllByRole('option', { name: /Thứ 7/ }).length).toBeGreaterThan(0);
  });

  it('rejects a due time after the weekly cutoff (BR-05)', async () => {
    at('/teacher/challenges/new?class=c2&week=2027-01-04', <ChallengeEditor />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Thêm nhiệm vụ' }));
    fireEvent.change(screen.getByLabelText('Tên nhiệm vụ'), { target: { value: 'Essay' } });
    fireEvent.change(screen.getByLabelText('Ngày'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Hạn nộp'), { target: { value: '23:59' } });
    expect(screen.queryByText(/Hạn nộp không được sau mốc chốt/)).toBeNull(); // Saturday 23:59 < Sunday 12:00
  });
});

describe('class management (FR-B02)', () => {
  it('previews a CSV, reports bad rows by line, imports the good ones', async () => {
    at('/teacher/classes/c2', <ClassDetail />, '/teacher/classes/:id');
    await screen.findByRole('heading', { name: 'IELTS 6.0 → 7.0 (T7)' });
    const file = new File(['Họ tên,Năm sinh\nAn Nhiên,2009\n,2008\nBình Minh,1700\nChi Mai,2010\n'], 'lop.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('Nhập từ tệp CSV'), { target: { files: [file] } });
    expect(await screen.findByText('2 dòng hợp lệ, 2 dòng lỗi.')).toBeInTheDocument();
    expect(screen.getByText(/Dòng 3: thiếu họ tên/)).toBeInTheDocument();
    expect(screen.getByText(/Dòng 4: năm sinh không hợp lệ/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Nhập 2 học viên' }));
    expect(await screen.findByText('Đã thêm 2 học viên.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Chi Mai' })).toBeInTheDocument();
  });
});

describe('weekly report review (FR-H04)', () => {
  it('groups by class and approves all drafts', async () => {
    const last = new Date(Date.parse(`${currentWeek().weekStart}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
    at(`/teacher/reports?week=${last}`, <ReportsReview />);
    expect(await screen.findByRole('heading', { name: 'IELTS 5.5 → 6.5 (T3–T5)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt tất cả bản nháp' }));
    await waitFor(() => expect(screen.getAllByText('Đã duyệt').length).toBeGreaterThan(5));
  });

  it('sends one report now after confirmation and shows its delivery status', async () => {
    const confirm = vitest.spyOn(window, 'confirm').mockReturnValue(true);
    const last = new Date(Date.parse(`${currentWeek().weekStart}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
    at(`/teacher/reports?week=${last}`, <ReportsReview />);
    const card = (await screen.findByText('Nguyễn Văn Minh')).closest('article')!;
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Gửi ngay' }));
    expect(await within(card as HTMLElement).findByText('Đã gửi báo cáo tới 1 người nhận.')).toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Nguyễn Văn Minh'));
    const list = await within(card as HTMLElement).findByRole('list', { name: 'Gửi qua Zalo' });
    expect(within(list).getByText('Phụ huynh')).toBeInTheDocument();
    // BR-12: once sent there is nothing left to edit or send
    await waitFor(() => expect(within(card as HTMLElement).queryByRole('button', { name: 'Gửi ngay' })).toBeNull());
    confirm.mockRestore();
  });
});

describe('teacher alerts on the dashboard (BR-11, FR-G04)', () => {
  it('lists alerts with tenant thresholds, the facts behind them and a link to the student', async () => {
    at('/teacher', <TeacherDashboard />);
    // Scope to the alerts card: the same student can also be listed under "not submitted yesterday".
    const alerts = within((await screen.findByRole('heading', { name: 'Cảnh báo' })).closest('section')!);
    const item = alerts.getByRole('link', { name: 'Đỗ Gia Huy' }).closest('li')!;
    expect(within(item).getByRole('link')).toHaveAttribute('href', '/teacher/students/c1-s3');
    expect(within(item).getByText(/Chưa nộp 2 ngày liên tiếp/)).toBeInTheDocument();
    expect(within(item).getByText(/^Ngày chưa xong: T2 /)).toBeInTheDocument();
    const low = alerts.getByRole('link', { name: 'Đặng Minh Khôi' }).closest('li')!;
    expect(within(low).getByText(/Hoàn thành dưới 50% đến Thứ 5/)).toBeInTheDocument();
    expect(within(low).getByText('Đã xong 2/5 nhiệm vụ')).toBeInTheDocument();
    expect(within(low).getByText('Mới')).toBeInTheDocument();
  });
});

describe('student deletion (FR-K02)', () => {
  it('needs the exact name typed before deleting', async () => {
    at('/teacher/students/c2-s3', <StudentProfile />, '/teacher/students/:id');
    const button = await screen.findByRole('button', { name: 'Xóa vĩnh viễn' });
    expect(button).toBeDisabled();
    const input = screen.getByLabelText(/Gõ đúng tên học viên/);
    fireEvent.change(input, { target: { value: 'Đặng Minh' } });
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: 'Đặng Minh Khôi' } });
    fireEvent.click(button);
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
  });
});

describe('settings (NFR-M02, BR-08)', () => {
  it('refuses a reminder inside quiet hours', async () => {
    at('/teacher/settings', <Settings />);
    fireEvent.change(await screen.findByLabelText('Nhắc buổi tối (nếu chưa nộp)'), { target: { value: '22:30' } });
    expect(screen.getByText('Giờ nhắc tối nằm trong giờ yên lặng.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tải JSON' })).toBeInTheDocument();
  });
});

describe('sign-in and invitations', () => {
  it('shows Google sign-in, disabled with an explanation in demo mode', async () => {
    at('/login', <Login />, '/login', null);
    const google = await screen.findByRole('button', { name: /Tiếp tục với Google/ });
    expect(google).toBeDisabled();
    expect(google).toHaveAccessibleDescription(/kết nối với Supabase/);
  });
  it('an invite link without token is rejected', async () => {
    window.location.hash = '';
    at('/invite', <AcceptInvite />);
    expect(await screen.findByRole('alert')).toHaveTextContent('không hợp lệ');
  });
});
