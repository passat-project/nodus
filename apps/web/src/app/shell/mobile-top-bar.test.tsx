// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockOpenSearch = vi.fn();
const mockSetAssistantOpen = vi.fn();
let mockPathname = '/home';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
  useRouterState: ({
    select,
  }: {
    select: (s: { location: { pathname: string; searchStr: string } }) => string;
  }) => select({ location: { pathname: mockPathname, searchStr: '' } }),
}));

vi.mock('../../features/assistant/model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: () => true,
}));

vi.mock('../../features/assistant/model/assistant-store.js', () => ({
  useAssistantStore: (
    sel: (s: { open: boolean; setOpen: typeof mockSetAssistantOpen }) => unknown,
  ) => sel({ open: false, setOpen: mockSetAssistantOpen }),
}));

vi.mock('../../features/search/model/search-store.js', () => ({
  useSearchStore: (sel: (s: { openSearch: typeof mockOpenSearch }) => unknown) =>
    sel({ openSearch: mockOpenSearch }),
}));

vi.mock('../../features/notifications/components/bell-button.js', () => ({
  NotificationsBellButton: () => <button type="button" aria-label="Уведомления" />,
}));

vi.mock('../../features/tasks/components/running-timer-chip.js', () => ({
  RunningTimerChip: () => null,
}));

vi.mock('./portal-update-plate.js', () => ({
  PortalUpdatePlate: () => null,
}));

vi.mock('../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({ data: { newIncoming: 2 } }),
}));

vi.mock('../../shared/api/module-available.js', () => ({
  useModuleEnabled: () => true,
}));

vi.mock('../../shared/auth-store.js', () => ({
  useAuthStore: (sel: (s: { user: { permissions: string[]; modules: string[] } }) => unknown) =>
    sel({
      user: {
        permissions: ['correspondence.register'],
        modules: ['tasks', 'correspondence', 'chat', 'notifications'],
      },
    }),
}));

import { MobileTopBar } from './mobile-top-bar.js';

describe('MobileTopBar', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockOpenSearch.mockReset();
    mockSetAssistantOpen.mockReset();
    mockPathname = '/home';
  });

  it('открывает единый поиск без унаследованных ограничений, не дублируя ассистента из меню', () => {
    render(<MobileTopBar />);

    expect(screen.getByText(ui.auth.title)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.topbar.smartSearch }));
    expect(mockOpenSearch).toHaveBeenCalledTimes(1);

    expect(mockOpenSearch).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('button', { name: ui.assistant.openHint })).toBeNull();
  });

  it('показывает «Задачи и проекты» на /tasks и заголовок на /letters (подвкладки живут в пейджере)', () => {
    mockPathname = '/tasks';
    const { rerender } = render(<MobileTopBar />);
    expect(screen.getByRole('heading', { name: ui.mobile.nav.tasksAndProjects })).toBeTruthy();

    mockPathname = '/letters';
    rerender(<MobileTopBar />);
    expect(screen.getByRole('heading', { name: ui.nav.letters })).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});
