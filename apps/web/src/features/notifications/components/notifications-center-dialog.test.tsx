// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Notification, NotificationPage, NotificationSummary } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { NotificationsBellButton } from './bell-button.js';
import { NotificationsCenterDialog } from './notifications-center-dialog.js';

const openCardMock = vi.fn();

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCardMock,
}));
vi.mock('../../../shared/api-client.js', () => ({
  api: vi.fn(),
}));

const BASE_TIME = new Date().toISOString();

function makeNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seq: 10,
    priority: 'high',
    kind: 'chat.mention',
    sourceType: 'message',
    sourceId: '22222222-2222-4222-8222-222222222222',
    actor: { id: 'u1', displayName: 'Анна Петрова', avatarUrl: null },
    preview: 'Проверьте смету по разделу КЖ',
    urgentText: null,
    conversationId: '33333333-3333-4333-8333-333333333333',
    conversationTitle: 'Проект Север',
    messageId: '44444444-4444-4444-8444-444444444444',
    threadRootId: null,
    createdAt: BASE_TIME,
    readAt: null,
    ackAt: null,
    ...overrides,
  };
}

function renderWithQuery(uiNode: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  openCardMock.mockReset();
  vi.mocked(api).mockReset();
  useNotificationDetailStore.getState().reset();
});

describe('NotificationsBellButton и NotificationsCenterDialog (#1199)', () => {
  it('колокольчик показывает счётчик важных и открывает глобальный Центр уведомлений', async () => {
    const item = makeNotification();
    const summary: NotificationSummary = { attention: 2, urgent: 0, high: 2, medium: 0, low: 0 };

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) return summary;
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=attention')) {
        return { items: [item], nextCursor: '9', lastSeq: 10 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    renderWithQuery(
      <>
        <NotificationsBellButton />
        <NotificationsCenterDialog />
      </>,
    );

    const bell = screen.getByRole('button', { name: ui.notifications.bellLabel });
    await waitFor(() => expect(bell.textContent).toContain('2'));

    fireEvent.click(bell);

    await screen.findByText(/Проверьте смету по разделу КЖ/);
    // Кнопка догрузки появляется при непустом nextCursor.
    expect(screen.getByRole('button', { name: ui.notifications.loadMore })).toBeTruthy();

    // Просмотр списка ничего не гасит (POST /read не вызывался).
    const reads = vi.mocked(api).mock.calls.filter(([url]) => String(url).endsWith('/read'));
    expect(reads).toHaveLength(0);
  });

  it('клик по строке со ссылкой закрывает Центр и открывает карточку-источник', async () => {
    const item = makeNotification();
    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 1, urgent: 0, high: 1, medium: 0, low: 0 };
      }
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=attention')) {
        return { items: [item], nextCursor: null, lastSeq: 10 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    const rowText = await screen.findByText(/Проверьте смету по разделу КЖ/);
    fireEvent.click(rowText);

    expect(useNotificationDetailStore.getState().centerOpen).toBe(false);
    expect(openCardMock).toHaveBeenCalledWith(
      { kind: 'messenger', id: item.conversationId },
      expect.anything(),
    );
  });

  it('срочное уведомление открывает встроенный ридер внутри окна с возвратом к списку', async () => {
    const urgent = makeNotification({
      id: '99999999-9999-4999-8999-999999999999',
      priority: 'urgent',
      kind: 'urgent.message',
      preview: 'Короткое превью',
      urgentText: 'Полный текст важного распоряжения',
    });

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 1, urgent: 1, high: 0, medium: 0, low: 0 };
      }
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.endsWith('/read')) {
        return { ...urgent, readAt: BASE_TIME };
      }
      if (path.includes('filter=attention') || path.includes('filter=all')) {
        return { items: [urgent], nextCursor: null, lastSeq: 10 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    fireEvent.click(await screen.findByText(/Короткое превью/));
    await screen.findByText('Полный текст важного распоряжения');

    // Кнопка «К списку» возвращает в список Центра, не закрывая окно.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.backToList }));
    expect(useNotificationDetailStore.getState().centerOpen).toBe(true);
    expect(useNotificationDetailStore.getState().notificationId).toBeNull();
  });

  it('переключение на «История» запрашивает filter=all, а поиск отправляет параметр q', async () => {
    const readItem = makeNotification({
      id: '88888888-8888-4888-8888-888888888888',
      preview: 'Прочитанная запись истории',
      readAt: BASE_TIME,
    });

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 0, urgent: 0, high: 0, medium: 0, low: 0 };
      }
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=all')) {
        return { items: [readItem], nextCursor: null, lastSeq: 10 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    fireEvent.click(screen.getByRole('radio', { name: ui.notifications.modeHistory }));
    await screen.findByText(/Прочитанная запись истории/);

    const searchInput = screen.getByLabelText(ui.notifications.searchPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'истории' } });

    await waitFor(
      () => {
        const calls = vi.mocked(api).mock.calls.map(([u]) => String(u));
        expect(calls.some((u) => u.includes('filter=all') && u.includes('q='))).toBe(true);
      },
      { timeout: 2_000 },
    );

    fireEvent.click(screen.getByRole('button', { name: ui.notifications.searchClear }));
    expect((searchInput as HTMLInputElement).value).toBe('');
  });

  it('настройки DND, паузы, категорий и звука из шапки Центра отправляют PATCH /notifications/settings', async () => {
    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 0, urgent: 0, high: 0, medium: 0, low: 1 };
      }
      if (path.includes('/notifications/settings')) {
        return {
          dndEnabled: true,
          dndStart: '22:00',
          dndEnd: '08:00',
          pauseUntil: null,
          categories: {
            direct: { bell: false, push: true },
            mentions: { bell: true, push: true },
            reactions: { bell: false, push: false },
            groups: { bell: false, push: true },
            entity_chats: { bell: true, push: true },
            tasks: { bell: true, push: true },
            work_other: { bell: true, push: true },
          },
          soundEnabled: true,
          soundPreset: 'nodus',
        };
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    fireEvent.click(screen.getByRole('button', { name: ui.notifications.settingsButton }));
    const sw = await screen.findByRole('switch', { name: ui.notifications.dndTitle });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(sw);

    await waitFor(() => {
      expect(vi.mocked(api)).toHaveBeenCalledWith('/notifications/settings', {
        method: 'PATCH',
        body: { dndEnabled: false },
      });
    });

    // Включаем личные сообщения в колокольчике из матрицы категорий (#2021)
    const directBellSwitch = screen.getByRole('switch', {
      name: `${ui.notifications.categoryLabels.direct}: ${ui.notifications.categoryColBell}`,
    });
    fireEvent.click(directBellSwitch);
    await waitFor(() => {
      expect(vi.mocked(api)).toHaveBeenCalledWith('/notifications/settings', {
        method: 'PATCH',
        body: { categories: { direct: { bell: true } } },
      });
    });

    // Возвращаемся к списку и проверяем кнопку настроек звука (#2017)
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.backToList }));

    fireEvent.click(screen.getByRole('button', { name: ui.notifications.soundTitle }));
    const knockRadio = await screen.findByRole('radio', { name: /Стук/i });
    fireEvent.click(knockRadio);
    await waitFor(() => {
      expect(vi.mocked(api)).toHaveBeenCalledWith('/notifications/settings', {
        method: 'PATCH',
        body: { soundPreset: 'knock' },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: ui.notifications.soundPreviewUrgent }));

    const soundSwitch = await screen.findByRole('switch', { name: ui.notifications.soundTitle });
    expect(soundSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(soundSwitch);

    await waitFor(() => {
      expect(vi.mocked(api)).toHaveBeenCalledWith('/notifications/settings', {
        method: 'PATCH',
        body: { soundEnabled: false },
      });
    });
  });

  it('догрузка low не показывается при свёрнутой секции и появляется после раскрытия (#1199)', async () => {
    const lowItem = makeNotification({
      id: '77777777-7777-4777-8777-777777777777',
      priority: 'low',
      kind: 'chat.channel_post',
      preview: 'Пост канала с курсором',
    });

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 0, urgent: 0, high: 0, medium: 0, low: 60 };
      }
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=low')) {
        return { items: [lowItem], nextCursor: '40', lastSeq: 100 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    const lowToggle = await screen.findByText(ui.notifications.lowSection);
    // Секция низкого приоритета свёрнута — кнопки «Показать ещё» нет.
    expect(screen.queryByRole('button', { name: ui.notifications.loadMore })).toBeNull();

    // Раскрываем секцию низкого приоритета — кнопка «Показать ещё» появляется внутри неё.
    fireEvent.click(lowToggle);
    await screen.findByText(/Пост канала с курсором/);
    expect(screen.getByRole('button', { name: ui.notifications.loadMore })).toBeTruthy();
  });
});
