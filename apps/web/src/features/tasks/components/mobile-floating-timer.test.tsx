// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockOpenCard = vi.fn();
const mockPause = vi.fn();
const mockResume = vi.fn();
const mockStop = vi.fn();
let mockTimer: {
  entryId: string;
  state: 'running' | 'paused';
  startedAt: string;
  accumulatedSeconds: number;
  task: { id: string; number: number; title: string };
} | null = null;

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mockOpenCard,
}));

vi.mock('../../../shared/api/module-available.js', () => ({
  useModuleEnabled: () => true,
}));

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => true,
}));

vi.mock('../api/time-api.js', () => ({
  useRunningTimer: () => ({ data: mockTimer, dataUpdatedAt: Date.now() }),
  usePauseTimer: () => ({ mutate: mockPause, isPending: false }),
  useResumeTimer: () => ({ mutate: mockResume, isPending: false }),
  useStopTimer: () => ({ mutate: mockStop, isPending: false }),
}));

vi.mock('./task-time.js', () => ({
  useElapsed: () => '00:12:34',
}));

import { MobileFloatingTimer } from './mobile-floating-timer.js';

describe('MobileFloatingTimer (#1283)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTimer = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('не рендерится без активного таймера', () => {
    const { container } = render(<MobileFloatingTimer />);
    expect(container.innerHTML).toBe('');
  });

  it('показывает компактную капсулу времени без номера задачи и открывает шторку управления', () => {
    mockTimer = {
      entryId: 'e-1',
      state: 'running',
      startedAt: new Date().toISOString(),
      accumulatedSeconds: 754,
      task: { id: 't-5', number: 5, title: 'Согласовать смету корпуса Б' },
    };

    render(<MobileFloatingTimer />);
    const pill = screen.getByRole('button', { name: /00:12:34/ });
    expect(pill.textContent).toContain('00:12:34');
    expect(pill.textContent).not.toContain('№5');

    fireEvent.click(pill);
    expect(screen.getByText('Согласовать смету корпуса Б')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.timer.pauseShort }));
    expect(mockPause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.timer.stopShort }));
    expect(mockStop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Согласовать смету корпуса Б/ }));
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'task', id: 't-5' });
  });

  it('в состоянии паузы предлагает кнопку «Продолжить»', () => {
    mockTimer = {
      entryId: 'e-1',
      state: 'paused',
      startedAt: new Date().toISOString(),
      accumulatedSeconds: 754,
      task: { id: 't-5', number: 5, title: 'Согласовать смету корпуса Б' },
    };

    render(<MobileFloatingTimer />);
    fireEvent.click(screen.getByRole('button', { name: /00:12:34/ }));

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.timer.resumeShort }));
    expect(mockResume).toHaveBeenCalledTimes(1);
  });
});
