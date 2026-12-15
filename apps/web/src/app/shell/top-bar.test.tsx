// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { usePortalUpdateStore } from '../../features/portal-update/model/portal-update-store.js';

/**
 * Топбар #1038 (фаза B2): в оболочке кнопка «Скачать приложение» переезжает
 * в панель окна — в топбаре не рендерится; в браузере остаётся. Тяжёлые
 * соседи по топбару подменены заглушками — проверяется только условие
 * рендера DownloadAppButton.
 */

// Роутер — вне RouterProvider (паттерн right-rail.test.tsx).
let mockPathname = '/home';
vi.mock('@tanstack/react-router', () => ({
  useRouterState: (opts?: { select?: (s: unknown) => unknown }) =>
    opts?.select
      ? opts.select({ location: { pathname: mockPathname, searchStr: '' } })
      : { location: { pathname: mockPathname, searchStr: '' } },
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../features/assistant/model/use-assistant-enabled.js', () => ({
  useAssistantEnabled: () => false,
}));
vi.mock('../../features/home/components/home-greeting.js', () => ({
  HomeGreeting: () => null,
}));
vi.mock('../../features/notifications/components/bell-button.js', () => ({
  NotificationsBellButton: () => null,
}));
vi.mock('../../features/tasks/components/running-timer-chip.js', () => ({
  RunningTimerChip: () => null,
}));
vi.mock('./profile-menu.js', () => ({ ProfileMenu: () => null }));
let mockChatUnread: unknown = undefined;
let mockLetterCounters: unknown = undefined;
let mockCalendarCounters: unknown = undefined;
let mockAbsenceCounters: unknown = undefined;
vi.mock('../../shared/chat/chat-queries.js', () => ({
  useChatUnreadSummary: () => ({ data: mockChatUnread }),
}));
vi.mock('../../shared/api/letters-counters.js', () => ({
  useLetterCounters: () => ({ data: mockLetterCounters }),
}));
vi.mock('../../shared/api/calendar-counters.js', () => ({
  useCalendarCounters: () => ({ data: mockCalendarCounters }),
}));
vi.mock('../../shared/api/absence-counters.js', () => ({
  useAbsenceCounters: () => ({ data: mockAbsenceCounters }),
}));
vi.mock('../../shared/api/absences-available.js', () => ({
  absencesAvailable: () => true,
}));
vi.mock('./download-app-button.js', () => ({
  DownloadAppButton: () => <div data-testid="download-app-button" />,
}));

import { TopBar } from './top-bar.js';

afterEach(() => {
  cleanup();
  mockPathname = '/home';
  mockChatUnread = undefined;
  mockLetterCounters = undefined;
  mockCalendarCounters = undefined;
  mockAbsenceCounters = undefined;
  delete window.nodusDesktop;
  usePortalUpdateStore.setState({ updateAvailable: false, latestVersion: null });
  window.history.replaceState(null, '', '/');
});

describe('DownloadAppButton в топбаре (#1038)', () => {
  it('в браузере — на месте', () => {
    render(<TopBar />);
    expect(screen.getByTestId('download-app-button')).toBeTruthy();
  });

  it('в оболочке — скрыта (кнопка переехала в панель окна)', () => {
    window.nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
    } as unknown as typeof window.nodusDesktop;
    render(<TopBar />);
    expect(screen.queryByTestId('download-app-button')).toBeNull();
  });
});

/** #1038 (фаза G): «Что нового» ушло из строки топбара в меню аватара —
 *  кнопки-искорки в топбаре больше нет (вход — ProfileMenu). */
describe('«Что нового» в топбаре (#1038 фаза G)', () => {
  it('кнопки WhatsNewButton в строке нет — вход через меню аватара', () => {
    render(<TopBar />);
    expect(screen.queryByRole('button', { name: ui.whatsNew.open })).toBeNull();
  });
});

/** #1038 (фаза F): плашка «Портал обновился» — в потоке правой группы
 *  топбара, только в браузере при updateAvailable. */
describe('Плашка обновления портала в топбаре (#1038 фаза F)', () => {
  it('без обновления — плашки нет', () => {
    render(<TopBar />);
    expect(screen.queryByText(ui.desktop.updatePlate)).toBeNull();
  });

  it('в браузере при updateAvailable — плашка в строке топбара', () => {
    usePortalUpdateStore.setState({ updateAvailable: true });
    render(<TopBar />);
    const plate = screen.getByText(ui.desktop.updatePlate);
    expect(plate).toBeTruthy();
    expect(plate.closest('header[data-topbar]')).toBeTruthy();
  });

  it('в оболочке — плашки нет (обновление применяет панель окна)', () => {
    usePortalUpdateStore.setState({ updateAvailable: true });
    window.nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
    } as unknown as typeof window.nodusDesktop;
    render(<TopBar />);
    expect(screen.queryByText(ui.desktop.updatePlate)).toBeNull();
  });
});

describe('Счётчики вкладок топбара для Мессенджера и Корреспонденции (#1416)', () => {
  it('отображает 4-уровневые счётчики 2 рабочих вкладок Мессенджера (#1510)', () => {
    mockPathname = '/chat';
    mockChatUnread = {
      total: { urgent: 0, important: 1, normal: 2, quiet: 0 },
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 2, quiet: 0 },
    };
    render(<TopBar />);
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('отображает 4-уровневые счётчики вкладок Корреспонденции (Входящие и Исходящие)', () => {
    mockPathname = '/letters';
    mockLetterCounters = {
      actionRequired: 9,
      newIncoming: 0,
      incomingActionRequired: 6,
      outgoingActionRequired: 3,
      overdue: 0,
      buckets: { urgent: 0, important: 6, normal: 3, quiet: 0 },
      newBuckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      incomingBuckets: { urgent: 0, important: 6, normal: 0, quiet: 0 },
      outgoingBuckets: { urgent: 0, important: 0, normal: 3, quiet: 0 },
    };
    render(<TopBar />);
    expect(screen.getByText('6')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('отображает 4-уровневые счётчики вкладок Календаря (Встречи и Ресурсы, #1495)', () => {
    mockPathname = '/calendar';
    mockCalendarCounters = {
      buckets: { urgent: 0, important: 2, normal: 5, quiet: 0 },
      invitations: { urgent: 0, important: 2, normal: 0, quiet: 0 },
      requests: { urgent: 0, important: 0, normal: 5, quiet: 0 },
      canReviewRequests: true,
    };
    render(<TopBar />);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('5')).toBeTruthy();
  });

  it('отображает 4-уровневый счётчик вкладки Отсутствия в разделе Компания (#1485)', () => {
    mockPathname = '/company';
    mockAbsenceCounters = {
      buckets: { urgent: 0, important: 3, normal: 1, quiet: 0 },
      inbox: { urgent: 0, important: 3, normal: 1, quiet: 0 },
      mine: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      canApprove: true,
    };
    const { rerender } = render(<TopBar />);
    expect(screen.getByText('3')).toBeTruthy();

    mockAbsenceCounters = {
      buckets: { urgent: 1, important: 3, normal: 0, quiet: 0 },
      inbox: { urgent: 1, important: 3, normal: 0, quiet: 0 },
      mine: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      canApprove: true,
    };
    rerender(<TopBar />);
    expect(document.querySelector('[data-slot="urgent-unread-badge"]')).not.toBeNull();
  });
});
