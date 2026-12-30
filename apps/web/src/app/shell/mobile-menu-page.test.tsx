// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mockNavigate = vi.fn();
const mockOpenCard = vi.fn();
const mockLogout = vi.fn();
const mockToggleTheme = vi.fn();
const mockSetAssistantOpen = vi.fn();
const mockTriggerInstall = vi.fn().mockResolvedValue('accepted');
const mockShowWhatsNew = vi.fn();
const mockRefreshPwa = vi.fn();
const standalone = vi.hoisted(() => ({ value: true }));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('../../shared/lib/pwa-install.js', () => ({
  isIosDevice: () => false,
  isStandalonePwa: () => standalone.value,
  usePwaInstallStore: (
    sel: (s: {
      deferredPrompt: object;
      isInstalled: boolean;
      triggerInstall: typeof mockTriggerInstall;
    }) => unknown,
  ) =>
    sel({
      deferredPrompt: {},
      isInstalled: false,
      triggerInstall: mockTriggerInstall,
    }),
}));

vi.mock('../../shared/lib/pwa-service-worker.js', () => ({
  refreshPwa: () => mockRefreshPwa(),
}));

vi.mock('../../features/whats-new/model/latest-release-version.js', () => ({
  LATEST_RELEASE_VERSION: '1.2.3',
}));

vi.mock('../../features/whats-new/model/whats-new-store.js', () => ({
  isUnseen: () => true,
  useWhatsNewStore: (
    sel: (s: { seen: Record<string, string>; show: typeof mockShowWhatsNew }) => unknown,
  ) => sel({ seen: {}, show: mockShowWhatsNew }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn() },
}));

vi.mock('./use-card-stack.js', () => ({
  useOpenCard: () => mockOpenCard,
}));

vi.mock('../../shared/auth-store.js', () => ({
  useAuthStore: (
    sel: (s: {
      user: { id: string; displayName: string; email: string };
      logout: typeof mockLogout;
    }) => unknown,
  ) =>
    sel({
      user: { id: 'u-1', displayName: 'Анна Петрова', email: 'anna@nodus.by' },
      logout: mockLogout,
    }),
}));

vi.mock('./shell-store.js', () => ({
  useShellStore: (sel: (s: { theme: 'light'; toggleTheme: typeof mockToggleTheme }) => unknown) =>
    sel({ theme: 'light', toggleTheme: mockToggleTheme }),
}));

vi.mock('../../shared/api/module-available.js', () => ({
  useModuleEnabled: () => true,
}));

vi.mock('../../shared/api/calendar-counters.js', () => ({
  useCalendarCounters: () => ({ data: undefined }),
}));

vi.mock('../../shared/api/absence-counters.js', () => ({
  useAbsenceCounters: () => ({ data: undefined }),
}));

vi.mock('../../shared/api/absences-available.js', () => ({
  absencesAvailable: () => true,
}));

vi.mock('../../shared/api/kb-available.js', () => ({
  kbAvailable: () => true,
}));

vi.mock('../../shared/api/reports-available.js', () => ({
  reportsAvailableForModules: () => true,
}));

vi.mock('../../shared/api/calendar-available.js', () => ({
  calendarAvailable: () => true,
}));

vi.mock('../../features/assistant/model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: () => true,
}));

vi.mock('../../features/assistant/model/assistant-store.js', () => ({
  useAssistantStore: (sel: (s: { setOpen: typeof mockSetAssistantOpen }) => unknown) =>
    sel({ setOpen: mockSetAssistantOpen }),
}));

vi.mock('../../shared/desktop/desktop-bridge.js', () => ({
  isDesktopShell: () => false,
}));

vi.mock('../../shared/ui/person-avatar.js', () => ({
  PersonAvatarById: () => <span data-testid="avatar" />,
}));

import { MobileMenuPage } from './mobile-menu-page.js';

describe('MobileMenuPage', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockNavigate.mockReset();
    mockOpenCard.mockReset();
    mockLogout.mockReset();
    mockToggleTheme.mockReset();
    mockSetAssistantOpen.mockReset();
    mockRefreshPwa.mockReset();
    standalone.value = true;
  });

  it('открывает профиль и вторичные модули (без дублей Проектов и ИИ), переключает тему и вызывает logout', () => {
    render(<MobileMenuPage />);

    expect(screen.getByText('Анна Петрова')).toBeTruthy();

    // Проекты (вкладка Задачи) и NodusAI (центр нижнего бара) не дублируются в «Меню».
    expect(screen.queryByText(ui.mobile.menu.projects)).toBeNull();
    expect(screen.queryByText(ui.mobile.menu.assistant)).toBeNull();

    fireEvent.click(screen.getByText('Анна Петрова'));
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'employee', id: 'u-1' });

    fireEvent.click(screen.getByText(ui.mobile.menu.kb));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/company/kb', state: expect.any(Function) }),
    );
    const kbState = (
      mockNavigate.mock.calls.at(-1)![0] as {
        state: (prev: Record<string, unknown>) => Record<string, unknown>;
      }
    ).state({ nodusExitGuard: true, key: 'k-1' });
    expect(kbState.nodusExitGuard).toBeUndefined();

    fireEvent.click(screen.getByText(ui.mobile.menu.reports));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/reports', search: {}, state: expect.any(Function) }),
    );

    fireEvent.click(screen.getByText(ui.mobile.menu.employees));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/company', search: {}, state: expect.any(Function) }),
    );

    fireEvent.click(screen.getByText(ui.mobile.menu.absences));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/company',
        search: { view: 'absences' },
        state: expect.any(Function),
      }),
    );

    fireEvent.click(screen.getByText(ui.mobile.menu.crm));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/crm', state: expect.any(Function) }),
    );

    fireEvent.click(screen.getByText(ui.mobile.menu.calendar));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/calendar', search: {}, state: expect.any(Function) }),
    );

    fireEvent.click(screen.getByRole('switch'));
    expect(mockToggleTheme).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText(ui.mobile.menu.whatsNew));
    expect(mockShowWhatsNew).toHaveBeenCalledWith('u-1', '1.2.3', 'manual');

    fireEvent.click(screen.getByText(ui.mobile.menu.installApp));
    expect(mockTriggerInstall).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText(ui.mobile.menu.updateApp));
    expect(mockRefreshPwa).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText(ui.mobile.menu.logout));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('в браузере (не standalone) кнопки обновления приложения нет', () => {
    standalone.value = false;
    render(<MobileMenuPage />);
    expect(screen.queryByText(ui.mobile.menu.updateApp)).toBeNull();
  });

  it('пункт «Безопасность» открывает окно активных сессий и смены пароля (#2060)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MobileMenuPage />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText(ui.auth.securityMenuLabel));
    expect(await screen.findByRole('dialog', { name: ui.auth.securityDialogTitle })).not.toBeNull();
  });
});
