// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: '/tasks' } }),
  Link: ({ children, ...rest }: { children: React.ReactNode; [k: string]: unknown }) => (
    <a {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)}>{children}</a>
  ),
}));

let chatUrgent = 0;

vi.mock('../../shared/chat/chat-queries.js', () => ({
  useChatUnreadSummary: () => ({
    data: {
      total: { urgent: chatUrgent, important: 2, normal: 0, quiet: 0 },
      chats: { urgent: chatUrgent, important: 2, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      tasks: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      letters: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({
    data: {
      actionRequired: 5,
      newIncoming: 0,
      incomingActionRequired: 5,
      outgoingActionRequired: 0,
      overdue: 0,
      buckets: { urgent: 0, important: 0, normal: 5, quiet: 0 },
      newBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      incomingBuckets: { urgent: 0, important: 0, normal: 5, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/api/tasks-counters.js', () => ({
  useTaskCounters: () => ({
    data: {
      actionRequired: 3,
      overdue: 1,
      buckets: { urgent: 0, important: 3, normal: 0, quiet: 0 },
      byRole: {
        assignee: { urgent: 0, important: 3, normal: 0, quiet: 0 },
        creator: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        coexecutor: { urgent: 0, important: 0, normal: 0, quiet: 0 },
        observer: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      },
    },
  }),
}));

vi.mock('../../shared/api/projects-counters.js', () => ({
  useProjectCounters: () => ({
    data: {
      actionRequired: 4,
      buckets: { urgent: 0, important: 0, normal: 4, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/api/calendar-counters.js', () => ({
  useCalendarCounters: () => ({
    data: {
      buckets: { urgent: 0, important: 7, normal: 1, quiet: 0 },
      invitations: { urgent: 0, important: 7, normal: 0, quiet: 0 },
      requests: { urgent: 0, important: 0, normal: 1, quiet: 0 },
      canReviewRequests: true,
    },
  }),
}));

vi.mock('../../shared/api/absence-counters.js', () => ({
  useAbsenceCounters: () => ({
    data: {
      buckets: { urgent: 0, important: 6, normal: 0, quiet: 0 },
      inbox: { urgent: 0, important: 6, normal: 0, quiet: 0 },
      mine: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      canApprove: true,
    },
  }),
}));

vi.mock('../../shared/auth-store.js', () => {
  const state = {
    user: {
      id: 'u1',
      permissions: [] as string[],
      modules: ['tasks', 'correspondence', 'projects', 'chat', 'calendar', 'absences'] as
        string[] | undefined,
    },
  };
  const useAuthStore = Object.assign((sel: (s: typeof state) => unknown) => sel(state), {
    getState: () => state,
    subscribe: () => () => {},
  });
  return { useAuthStore };
});

import { NodeRail } from './node-rail.js';

afterEach(() => {
  chatUrgent = 0;
  cleanup();
});

describe('NodeRail — единые 4-уровневые счётчики портала (#1416)', () => {
  it('выводит счётчики Мессенджера, Задач, Корреспонденции, Проектов, Календаря и Компании', () => {
    render(<NodeRail />);
    expect(screen.getAllByText('2').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3').length).toBeGreaterThan(0);
    expect(screen.getAllByText('5').length).toBeGreaterThan(0);
    expect(screen.getAllByText('4').length).toBeGreaterThan(0);
    expect(screen.getAllByText('7').length).toBeGreaterThan(0);
    expect(screen.getAllByText('6').length).toBeGreaterThan(0);
  });

  it('монтирует SVG-градиент срочности только при наличии срочных модулей (#1566)', () => {
    const { rerender } = render(<NodeRail />);
    expect(document.getElementById('nodus-urgent-rail-grad')).toBeNull();

    chatUrgent = 1;
    rerender(<NodeRail />);
    expect(document.getElementById('nodus-urgent-rail-grad')).not.toBeNull();
  });
});
