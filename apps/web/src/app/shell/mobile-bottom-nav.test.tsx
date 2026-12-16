// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockNavigate = vi.fn();
let mockPathname = '/chat';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: mockPathname } }),
}));

vi.mock('../../shared/api/module-available.js', () => ({
  useModuleEnabled: () => true,
}));

vi.mock('../../shared/api/tasks-counters.js', () => ({
  useTaskCounters: () => ({
    data: {
      actionRequired: 3,
      overdue: 0,
      buckets: { urgent: 0, important: 0, normal: 3, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/api/projects-counters.js', () => ({
  useProjectCounters: () => ({
    data: {
      actionRequired: 1,
      buckets: { urgent: 0, important: 0, normal: 1, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({
    data: {
      actionRequired: 120,
      buckets: { urgent: 0, important: 120, normal: 0, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/chat/chat-queries.js', () => ({
  useChatUnreadSummary: () => ({
    data: {
      total: { urgent: 0, important: 2, normal: 3, quiet: 0 },
      chats: { urgent: 0, important: 2, normal: 2, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 1, quiet: 0 },
      tasks: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      letters: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    },
  }),
}));

vi.mock('../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string; displayName: string } }) => unknown) =>
    sel({ user: { id: 'me-1', displayName: 'Иван Петров' } }),
}));

const mockSetAssistantOpen = vi.fn();
let mockAssistantOpen = false;

vi.mock('../../features/assistant/model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: () => true,
}));

vi.mock('../../features/assistant/model/assistant-store.js', () => ({
  useAssistantStore: (sel: (s: { open: boolean; setOpen: (v: boolean) => void }) => unknown) =>
    sel({ open: mockAssistantOpen, setOpen: mockSetAssistantOpen }),
}));

vi.mock('../../shared/ui/person-avatar.js', () => ({
  PersonAvatarById: () => <span data-testid="user-avatar" />,
}));

import { MobileBottomNav } from './mobile-bottom-nav.js';

describe('MobileBottomNav', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockNavigate.mockReset();
    mockSetAssistantOpen.mockReset();
    mockPathname = '/chat';
    mockAssistantOpen = false;
  });

  it('рендерит 5 пунктов (Задачи · Письма · Nodus · Чаты · Меню), форматирует бейджи (вкл. 99+) и переключает окно ИИ', () => {
    render(<MobileBottomNav />);

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(5);
    // Центральная 3-я кнопка — Nodus (ИИ-ассистент).
    expect(buttons[2]?.textContent).toContain(ui.mobile.nav.nodus);
    // Счётчик объединённой вкладки «Задачи и проекты»: 3 (задачи) + 1 (проекты) = 4 (#1416).
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('99+')).toBeTruthy();
    // Старший приоритет чата — important: 2 (PriorityCountBadge показывает только старший уровень).
    expect(screen.getByText('2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.nav.nodus }));
    expect(mockSetAssistantOpen).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.mobile.nav.tasks) }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/tasks', replace: true });

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.nav.menu }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/menu', replace: true });
  });

  it('плавно прокручивает контент наверх при повторном тапе по активной вкладке', () => {
    const root = document.createElement('div');
    root.id = 'content';
    Object.defineProperty(root, 'scrollTop', { value: 240, configurable: true });
    const scrollTo = vi.fn();
    root.scrollTo = scrollTo;
    document.body.appendChild(root);

    render(<MobileBottomNav />);

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.mobile.nav.chat) }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(mockNavigate).not.toHaveBeenCalled();

    document.body.removeChild(root);
  });
});
