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
  useTaskCounters: () => ({ data: { actionRequired: 3 } }),
}));

vi.mock('../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({ data: { actionRequired: 120 } }),
}));

vi.mock('../../shared/chat/chat-queries.js', () => ({
  useChatUnreadSummary: () => ({ data: { total: 5, chats: 4, entities: 1 } }),
}));

vi.mock('../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { id: string; displayName: string } }) => unknown) =>
    sel({ user: { id: 'me-1', displayName: 'Иван Петров' } }),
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
    mockPathname = '/chat';
  });

  it('рендерит ровно 4 пункта (Задачи · Письма · Чаты · Меню), форматирует бейджи (вкл. 99+) и навигирует по тапу', () => {
    const onToggleMenu = vi.fn();
    const onCloseMenu = vi.fn();
    render(
      <MobileBottomNav menuOpen={false} onToggleMenu={onToggleMenu} onCloseMenu={onCloseMenu} />,
    );

    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('99+')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.mobile.nav.tasks) }));
    expect(onCloseMenu).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/tasks' });

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.nav.menu }));
    expect(onToggleMenu).toHaveBeenCalledTimes(1);
  });

  it('плавно прокручивает контент наверх при повторном тапе по активной вкладке', () => {
    const root = document.createElement('div');
    root.id = 'content';
    Object.defineProperty(root, 'scrollTop', { value: 240, configurable: true });
    const scrollTo = vi.fn();
    root.scrollTo = scrollTo;
    document.body.appendChild(root);

    render(<MobileBottomNav menuOpen={false} onToggleMenu={vi.fn()} onCloseMenu={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.mobile.nav.chat) }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(mockNavigate).not.toHaveBeenCalled();

    document.body.removeChild(root);
  });
});
