// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ui } from '@nodus/contracts';

import { stubLoadedImage } from '../../../test/stub-loaded-image.js';
import { useNotificationsToastStore } from '../model/toast-store.js';
import { NotificationToasts } from './notification-toasts.js';

// Реальный router.tsx (втянут через open-notification) строит дерево маршрутов
// на импорте — мокаем как notification-reader.test; useNavigate — точечно,
// остальная библиотека настоящая (паттерн reader-теста).
vi.mock('../../../app/router.js', () => ({
  router: { state: { location: { pathname: '/home' } }, navigate: vi.fn() },
}));
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useRouterState: (opts?: { select?: (s: unknown) => unknown }) => {
      const state = { location: { pathname: viewState.pathname, searchStr: '' } };
      return opts?.select ? opts.select(state) : state;
    },
  };
});
const openCard = vi.hoisted(() => vi.fn());
const viewState = vi.hoisted(() => ({
  pathname: '/home',
  cardStack: [] as unknown[],
  modalCovered: false,
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCard,
  useCardStack: () => viewState.cardStack,
}));
vi.mock('../../../shared/attention/modal-layers.js', () => ({
  useModalLayerCovered: () => viewState.modalCovered,
}));
vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useConversations: () => ({ data: { items: [] } }),
}));
vi.mock('../model/use-pause-escalation.js', () => ({ usePauseEscalation: () => undefined }));

// Сводка журнала — единственный источник внимания (#616): данные теста.
const summary = vi.hoisted(() => ({ attention: 1 }));
const settingsData = vi.hoisted(() => ({
  current: undefined as { dndEnabled: boolean; dndStart: string; dndEnd: string } | undefined,
}));
const readMutate = vi.hoisted(() => vi.fn());
vi.mock('../api/notifications-api.js', () => ({
  useNotificationSummary: () => ({ data: summary }),
  useNotificationSettings: () => ({ data: settingsData.current }),
  useReadNotification: () => ({ mutate: readMutate }),
}));

function mountToasts(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(<NotificationToasts />, { wrapper });
}

afterEach(() => {
  cleanup();
  settingsData.current = undefined;
  delete window.nodusDesktop;
  window.history.replaceState(null, '', '/');
  viewState.pathname = '/home';
  viewState.cardStack = [];
  viewState.modalCovered = false;
});

/** #616: сводная «Требуют внимания» следует журналу — внимание угасло,
 *  карточка гаснет сама (раньше локальный счётчик висел бесконечно). */
describe('NotificationToasts: сводная следует журналу (#616)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 1, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('attention 0 — карточка «Требуют внимания» исчезает сама', async () => {
    summary.attention = 0;
    mountToasts();
    await waitFor(() => {
      expect(useNotificationsToastStore.getState().actions.count).toBe(0);
    });
  });

  it('attention > 0 — карточка остаётся, синк получил значение сводки', async () => {
    summary.attention = 2;
    const syncSpy = vi.spyOn(useNotificationsToastStore.getState(), 'syncWithAttention');
    mountToasts();
    await waitFor(() => {
      expect(syncSpy).toHaveBeenCalledWith(2);
    });
    expect(useNotificationsToastStore.getState().actions.count).toBe(1);
  });

  it('показывает число непрочитанных из сводки, а не число срабатываний (#1233)', () => {
    summary.attention = 9;
    mountToasts();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.queryByText('1')).toBeNull();
  });

  it('при attention > 999 форматирует счётчик как «999+» в унисон с колокольчиком (#1233)', () => {
    summary.attention = 1200;
    mountToasts();
    expect(screen.getByText('999+')).toBeTruthy();
    expect(screen.queryByText('1200')).toBeNull();
  });
});

describe('NotificationToasts: клик ведёт к источнику', () => {
  const LETTER = '44444444-4444-4444-8444-444444444444';

  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'k1',
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
          snapshot: {
            notificationId: '55555555-5555-4555-8555-555555555555',
            userId: '22222222-2222-4222-8222-222222222222',
            priority: 'high',
            kind: 'letter.arrived',
            sourceType: 'letter',
            sourceId: LETTER,
            conversationId: null,
            conversationTitle: null,
            messageId: null,
            threadRootId: null,
            preview: 'Письмо пришло',
            actorName: null,
          },
        },
      ],
      actions: { count: 0, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('уведомление письма открывает карточку письма, а не читалку на Главной', () => {
    mountToasts();
    const preview = screen.getAllByText('Письмо пришло').at(-1)!;
    fireEvent.click(preview);
    expect(openCard).toHaveBeenCalledWith({ kind: 'letter', id: LETTER }, undefined);
  });

  it('уведомление об отсутствии помечает прочитанным и переводит в раздел отсутствий (W14-14)', () => {
    const ABSENCE = '66666666-6666-4666-8666-666666666666';
    const NOTIF_ID = '77777777-7777-4777-8777-777777777777';
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'abs-1',
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
          snapshot: {
            notificationId: NOTIF_ID,
            userId: '22222222-2222-4222-8222-222222222222',
            priority: 'high',
            kind: 'absence.requested',
            sourceType: 'absence',
            sourceId: ABSENCE,
            conversationId: null,
            conversationTitle: null,
            messageId: null,
            threadRootId: null,
            preview: 'Заявка на отпуск',
            actorName: null,
          },
        },
      ],
    });
    mountToasts();
    fireEvent.click(screen.getByText('Заявка на отпуск'));
    expect(readMutate).toHaveBeenCalledWith(NOTIF_ID);
  });

  it('синхронизирует DND-расписание из useNotificationSettings в toast-store (W14-12)', async () => {
    settingsData.current = { dndEnabled: false, dndStart: '23:15', dndEnd: '07:45' };
    mountToasts();
    await waitFor(() => {
      expect(useNotificationsToastStore.getState().dnd).toEqual({
        enabled: false,
        start: '23:15',
        end: '07:45',
      });
    });
  });
});

/** #1149: «+1» — то же окно тоста, таймер обязан начаться заново. */
describe('NotificationToasts: «+1» перевзводит автоскрытие (#1149)', () => {
  const LETTER = '44444444-4444-4444-8444-444444444444';

  const seed = (count: number) =>
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'ttl',
          count,
          attempt: 0,
          addedAt: Date.now(),
          snapshot: {
            notificationId: '55555555-5555-4555-8555-555555555555',
            userId: '22222222-2222-4222-8222-222222222222',
            priority: 'high',
            kind: 'letter.arrived',
            sourceType: 'letter',
            sourceId: LETTER,
            conversationId: null,
            conversationTitle: null,
            messageId: null,
            threadRootId: null,
            preview: 'Письмо пришло',
            actorName: null,
          },
        },
      ],
      actions: { count: 0, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    seed(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('второе сообщение на 7-й секунде продлевает жизнь тоста ещё на 8 с', async () => {
    mountToasts();
    expect(screen.queryByText('Письмо пришло')).not.toBeNull();

    await act(async () => vi.advanceTimersByTime(7_000));
    // «+1»: тот же ключ, count/addedAt обновились.
    await act(async () => seed(2));
    await act(async () => vi.advanceTimersByTime(2_000));

    // Без фикса таймер первого окна уже погасил тост на 8-й секунде.
    expect(screen.queryByText('Письмо пришло')).not.toBeNull();

    await act(async () => vi.advanceTimersByTime(6_500));
    expect(screen.queryByText('Письмо пришло')).toBeNull();
  });
});

/** #1038 (фаза F): личный стек — колонка ПОД топбаром СПРАВА, по геометрии
 *  десктопных попапов (360/зазор 5/предел 3); в оболочке не рендерится
 *  вовсе (нативные попапы). */
describe('NotificationToasts: колонка под топбаром справа (#1038)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('в браузере — колонка справа под линией топбара (геометрия попапов)', () => {
    mountToasts();
    const column = screen.getByLabelText(ui.notifications.bellLabel);
    // absolute внутри мягкой рамы: right-4 = px-4 топбара (правый край по
    // группе иконок при любом --ui-scale); top = низ h-14 шапки (3.5rem того
    // же rem-пространства) + ясный зазор 14px — карточка не налезает на
    // линию разделителя; карточка 360, зазор 5, z тостов.
    for (const cls of [
      'right-4',
      'top-[calc(3.5rem+14px)]',
      'w-[360px]',
      'gap-[5px]',
      'z-[70]',
      'absolute',
    ]) {
      expect(column.classList.contains(cls)).toBe(true);
    }
  });

  it('в десктоп-оболочке — не рендерится вовсе (нативные попапы)', () => {
    window.nodusDesktop = {
      shellVersion: '1.0.0',
      platform: 'windows',
    } as unknown as typeof window.nodusDesktop;
    mountToasts();
    expect(screen.queryByLabelText(ui.notifications.bellLabel)).toBeNull();
  });
  it('стек на обычном месте: top = низ шапки + зазор', () => {
    mountToasts();
    const column = screen.getByLabelText(ui.notifications.bellLabel);
    expect(column.classList.contains('top-[calc(3.5rem+14px)]')).toBe(true);
  });

  it('рендерит реальный avatarUrl сотрудника и системную иконку при actorName=null (#1626)', () => {
    const restore = stubLoadedImage();
    try {
      useNotificationsToastStore.setState({
        personal: [
          {
            key: 'ava-toast',
            count: 1,
            attempt: 0,
            addedAt: Date.now(),
            snapshot: {
              notificationId: '55555555-5555-4555-8555-555555555551',
              userId: '22222222-2222-4222-8222-222222222222',
              priority: 'high',
              kind: 'task.deadline_changed',
              sourceType: 'task',
              sourceId: '44444444-4444-4444-8444-444444444441',
              conversationId: null,
              conversationTitle: null,
              messageId: null,
              threadRootId: null,
              subjectTitle: 'Платформа NormaCore',
              preview: 'Срок изменён: до 22.12 17:00',
              actorName: 'Иван Петров',
              actorId: '11111111-1111-4111-8111-111111111111',
              actorAvatarUrl: 'https://files.nodus.local/avatar/ivan.webp',
            },
          },
        ],
        actions: { count: 0, latest: null },
        mutedConversations: new Set<string>(),
        snoozedConversations: new Set<string>(),
        dnd: { enabled: false, start: '22:00', end: '08:00' },
      });
      mountToasts();
      const img = document.querySelector('[data-slot="avatar"] img');
      expect(img?.getAttribute('src')).toBe('https://files.nodus.local/avatar/ivan.webp');
      expect(screen.getByText('Платформа NormaCore')).toBeTruthy();
    } finally {
      restore();
    }
  });
});

describe('NotificationToasts: сводная «Требуют внимания» не перекрывает управление (#1811)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 1, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('на /tasks сводная скрыта — фильтры «Требует действия»/«Просрочено» свободны', () => {
    viewState.pathname = '/tasks';
    mountToasts();
    expect(screen.queryByText(ui.notifications.toastActionsSummary)).toBeNull();
  });

  it('при открытой карточке (card stack) сводная скрыта', () => {
    viewState.cardStack = [{ kind: 'task', id: 't-1' }];
    mountToasts();
    expect(screen.queryByText(ui.notifications.toastActionsSummary)).toBeNull();
  });

  it('при открытом модальном слое сводная скрыта', () => {
    viewState.modalCovered = true;
    mountToasts();
    expect(screen.queryByText(ui.notifications.toastActionsSummary)).toBeNull();
  });

  it('на обычной странице без карточки/модалки сводная показывается', () => {
    mountToasts();
    expect(screen.getByText(ui.notifications.toastActionsSummary)).toBeTruthy();
  });
});
