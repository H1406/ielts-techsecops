import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import './i18n/index.ts';

// Demo data is built around "today" and the week's cutoff (Sunday 12:00, BR-05), so tests run on a fixed clock:
// Wednesday 2026-12-02 10:00 in Asia/Ho_Chi_Minh, mid-week, before any cutoff. Only Date is faked (timers and
// promises stay real) and it keeps ticking. Tests for other moments call vi.setSystemTime in vi.hoisted, before the
// demo store is imported (see weekend.test.tsx).
export const TEST_NOW = new Date('2026-12-02T03:00:00Z');
vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
vi.setSystemTime(TEST_NOW);

afterEach(cleanup);
