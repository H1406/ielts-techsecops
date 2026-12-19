// Personalization impact analysis page in demo mode: before/after table, trend chart + table view, students by
// name, caveats, and the DA agent's demo-mode message. Teacher only.
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderAt } from '../test-utils.tsx';
import PersonalizationImpact from './PersonalizationImpact.tsx';

const route = [{ pattern: '/teacher/analytics', el: <PersonalizationImpact /> }];

beforeEach(() => { localStorage.clear(); });

describe('personalization impact (teacher)', () => {
  it('shows the before/after comparison with verdicts, caveats and the detected start', async () => {
    renderAt('/teacher/analytics?class=c1', route);
    expect(await screen.findByRole('heading', { name: 'Hiệu quả cá nhân hoá' })).toBeInTheDocument();
    expect(await screen.findByText(/Tự xác định: bắt đầu tuần/)).toBeInTheDocument();
    const cmp = screen.getByRole('heading', { name: 'Trước và sau' }).closest('section')!;
    const rows = within(cmp).getAllByRole('row');
    expect(rows).toHaveLength(7); // header + 6 metrics
    expect(within(cmp).getByRole('rowheader', { name: 'Điểm trắc nghiệm (bản chuẩn)' })).toBeInTheDocument();
    expect(screen.getByText(/không có nhóm đối chứng/)).toBeInTheDocument();
    // trend chart has an accessible name and a table view
    expect(screen.getByRole('img', { name: /Biểu đồ đường/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Xem bảng' }));
    expect(screen.getByRole('columnheader', { name: 'Giai đoạn' })).toBeInTheDocument();
  });

  it('lists students by name (not ranked) and lets the teacher pick the start week', async () => {
    renderAt('/teacher/analytics?class=c1', route);
    const sec = (await screen.findByRole('heading', { name: 'Từng học sinh' })).closest('section')!;
    const names = within(sec).getAllByRole('rowheader').map((h) => within(h).getByRole('link').textContent!);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'vi')));
    const input = screen.getByLabelText('Tuần bắt đầu cá nhân hoá');
    fireEvent.change(input, { target: { value: '2020-01-08' } });
    expect(await screen.findByText(/Bạn chọn: bắt đầu tuần/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tự xác định' }));
    expect(await screen.findByText(/Tự xác định: bắt đầu tuần/)).toBeInTheDocument();
  });

  it('the DA agent explains that demo mode does not call DeepSeek', async () => {
    renderAt('/teacher/analytics?class=c1', route);
    fireEvent.click(await screen.findByRole('button', { name: 'Hỏi trợ lý' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Chế độ demo không gọi trợ lý AI');
    expect(screen.getByText(/Chỉ gửi số liệu đã ẩn danh/)).toBeInTheDocument();
  });

  it('is refused to a student', async () => {
    renderAt('/teacher/analytics', route, 'student');
    expect(await screen.findByText(/Chỉ giáo viên phụ trách báo cáo/)).toBeInTheDocument();
  });
});
