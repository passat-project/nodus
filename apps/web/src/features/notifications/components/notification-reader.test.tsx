// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Notification, NotificationPage } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { registerModalLayer } from '../../../shared/attention/modal-layers.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { NotificationReader } from './notification-reader.js';

// #533: статические импорты — Vite-transform не входит в бюджет testTimeout.
// vi.mock хоистится выше импортов (Vitest docs), фабрики применяются и к ним.
vi.mock('../../../app/router.js', () => ({
  router: { state: { location: { pathname: '/home' } }, navigate: vi.fn() },
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../shared/api-client.js', () => ({
  api: vi.fn(),
}));

/**
 * Гигиена файла: тест открывает глобальный стор деталей — после теста
 * закрываем, чтобы состояние не влияло на будущие тесты в этом файле.
 * `cleanup()` нужен явно: RTL-автоочистка не включается без `globals: true`.
 * (Межфайлового протекания нет — Vitest изолирует модули по файлам.)
 */
afterEach(() => {
  cleanup();
  useNotificationDetailStore.getState().close();
});

/** #244: просмотр = прочтение — открытие карточки сразу гасит уведомление
 *  (POST /read уходит сам, без кнопки «Прочитать»), карточка остаётся
 *  открытой, «Перейти к источнику» на месте. */
describe('NotificationReader: авто-прочтение при открытии', () => {
  it('открытие непрочитанного шлёт read один раз; кнопки «Прочитать» нет, переход есть', async () => {
    const item: Notification = {
      id: '11111111-1111-4111-8111-111111111111',
      seq: 5,
      priority: 'high',
      kind: 'chat.mention',
      sourceType: 'message',
      sourceId: '22222222-2222-4222-8222-222222222222',
      actor: { id: 'u1', displayName: 'Анна', avatarUrl: null },
      preview: 'Упоминание в беседе',
      urgentText: null,
      conversationId: '33333333-3333-4333-8333-333333333333',
      conversationTitle: 'Проект А',
      messageId: '44444444-4444-4444-8444-444444444444',
      threadRootId: null,
      createdAt: new Date().toISOString(),
      readAt: null,
      ackAt: null,
    };
    const page = (): NotificationPage => ({ items: [item], nextCursor: null, lastSeq: item.seq });

    vi.mocked(api).mockImplementation(async (url) => {
      if (typeof url === 'string' && url.endsWith('/read')) {
        item.readAt = new Date().toISOString();
        return item;
      }
      return page();
    });

    useNotificationDetailStore.getState().open(item.id);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    render(<NotificationReader />, { wrapper });

    // Read ушёл сам — ровно один вызов на открытие (рефетчи его не множат).
    // Явный таймаут вместо дефолтной секунды: под параллельным turbo-прогоном
    // (api+web+contracts одновременно) первый запрос карточки выходит за 1 с и
    // тест флакал (#554).
    await waitFor(
      () => {
        const reads = vi.mocked(api).mock.calls.filter(([url]) => String(url).endsWith('/read'));
        expect(reads).toHaveLength(1);
      },
      { timeout: 5_000 },
    );
    // Кнопки «Прочитать» больше нет; переход к источнику остался.
    expect(screen.queryByText('Прочитать')).toBeNull();
    expect(screen.getByRole('button', { name: 'Перейти к источнику' })).toBeTruthy();
    // Карточка не закрылась сама: превью текста на экране.
    expect(screen.getByText('Упоминание в беседе')).toBeTruthy();
  });
});

describe('NotificationReader: Esc не закрывает два слоя (#1161)', () => {
  const item: Notification = {
    id: '55555555-5555-4555-8555-555555555555',
    seq: 7,
    priority: 'high',
    kind: 'chat.mention',
    sourceType: 'message',
    sourceId: '22222222-2222-4222-8222-222222222222',
    actor: { id: 'u1', displayName: 'Анна', avatarUrl: null },
    preview: 'Слои Esc',
    urgentText: null,
    conversationId: '33333333-3333-4333-8333-333333333333',
    conversationTitle: 'Проект А',
    messageId: '44444444-4444-4444-8444-444444444444',
    threadRootId: null,
    createdAt: new Date().toISOString(),
    readAt: new Date().toISOString(),
    ackAt: null,
  };

  function mountReader(): void {
    const page = (): NotificationPage => ({ items: [item], nextCursor: null, lastSeq: item.seq });
    vi.mocked(api).mockImplementation(async () => page());
    useNotificationDetailStore.getState().open(item.id);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    render(<NotificationReader />, { wrapper });
  }

  it('Esc закрывает ридер, когда верхних слоёв нет', async () => {
    mountReader();
    await screen.findByText('Слои Esc');

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(useNotificationDetailStore.getState().notificationId).toBeNull();
  });

  it('открытый модальный слой забирает Esc — ридер остаётся', async () => {
    mountReader();
    await screen.findByText('Слои Esc');
    const release = registerModalLayer(document.createElement('div'));

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(useNotificationDetailStore.getState().notificationId).toBe(item.id);
    release();
  });

  it('срочное уведомление вне первых 50 строк filter=all не схлопывается благодаря снимку (#1199)', async () => {
    const olderUrgent: Notification = {
      id: '77777777-7777-4777-8777-777777777777',
      seq: 1,
      priority: 'urgent',
      kind: 'urgent.message',
      sourceType: 'message',
      sourceId: '22222222-2222-4222-8222-222222222222',
      actor: { id: 'u1', displayName: 'Анна', avatarUrl: null },
      preview: 'Старое превью',
      urgentText: 'Полный текст срочного вне первой страницы all',
      conversationId: '33333333-3333-4333-8333-333333333333',
      conversationTitle: 'Проект А',
      messageId: '44444444-4444-4444-8444-444444444444',
      threadRootId: null,
      createdAt: new Date().toISOString(),
      readAt: null,
      ackAt: null,
    };

    // Первая страница filter=all НЕ содержит olderUrgent (имитация >50 записей).
    vi.mocked(api).mockImplementation(async (url) => {
      if (String(url).endsWith('/read'))
        return { ...olderUrgent, readAt: new Date().toISOString() };
      return { items: [], nextCursor: '50', lastSeq: 100 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().open(olderUrgent.id, true, olderUrgent);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<NotificationReader inline />, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    // Ридер остаётся открытым, показывает полный urgentText и шлёт POST /read.
    expect(await screen.findByText('Полный текст срочного вне первой страницы all')).toBeTruthy();
    await waitFor(() => {
      expect(vi.mocked(api)).toHaveBeenCalledWith(`/notifications/${olderUrgent.id}/read`, {
        method: 'POST',
      });
    });
    expect(useNotificationDetailStore.getState().notificationId).toBe(olderUrgent.id);
  });
});
