// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { NotificationSnapshot } from '@nodus/contracts';

import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { notifyDesktopJournal } from '../../../shared/desktop/journal-popup.js';
import { dismissPwaNotifications } from '../../../shared/lib/pwa-service-worker.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import {
  registerNotificationSink,
  type NotificationSink,
} from '../../../shared/socket/notification-bridge.js';
import { useNotificationsToastStore } from './toast-store.js';
import { useNotificationSink } from './use-notification-sink.js';

vi.mock('../../../shared/desktop/desktop-bridge.js', () => ({
  isDesktopShell: vi.fn(),
}));
vi.mock('../../../shared/desktop/journal-popup.js', () => ({
  notifyDesktopJournal: vi.fn(),
}));
vi.mock('../../../shared/lib/pwa-service-worker.js', () => ({
  dismissPwaNotifications: vi.fn(),
}));
vi.mock('../../../shared/socket/notification-bridge.js', () => ({
  registerNotificationSink: vi.fn(),
}));
// Реальный push фильтрует свои же события и открытую беседу (как в toast-stack.test).
vi.mock('../../../shared/auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: { id: ME } }) },
}));
vi.mock('../../../shared/chat/open-conversation.js', () => ({
  getOpenConversation: () => null,
  isOpenConversationAtBottom: () => false,
}));

const ME = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';

function snap(n: number): NotificationSnapshot {
  return {
    notificationId: `n${n}`,
    userId: ME,
    priority: 'high',
    kind: 'chat.direct_message',
    sourceId: CONV,
    conversationId: CONV,
    conversationTitle: 'Беседа',
    messageId: `m${n}`,
    threadRootId: null,
    preview: `текст ${n}`,
    actorName: 'Автор',
  };
}

/** Синк, захваченный при монтировании хука (мост замокан). */
let sink: NotificationSink | null = null;

function mount(): { queryClient: QueryClient; unmount: () => void } {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => useNotificationSink(), { wrapper });
  return { queryClient, unmount: rendered.unmount };
}

/** Канал будил по контуру (#618): в оболочке — попапы, в браузере — тосты. */
describe('useNotificationSink: канал по контуру', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sink = null;
    vi.mocked(registerNotificationSink).mockImplementation((next) => {
      sink = next;
    });
    useNotificationsToastStore.setState({
      personal: [],
      actions: { count: 0, latest: null },
      mutedConversations: new Set<string>(),
      snoozedConversations: new Set<string>(),
      dnd: { enabled: false, start: '22:00', end: '08:00' },
    });
  });

  it('браузер: событие — личный тост, без дублирующей инвалидации в обход батчера (#1431)', async () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    const { queryClient } = mount();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    sink?.dispatched(snap(1), 0);
    await waitFor(() => {
      expect(useNotificationsToastStore.getState().personal).toHaveLength(1);
    });
    expect(notifyDesktopJournal).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('оболочка: событие — попап оболочки, внутренний тост не всплывает (#618, #880)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(true);
    const { queryClient } = mount();
    const event = snap(2);
    sink?.dispatched(event, 0);
    expect(notifyDesktopJournal).toHaveBeenCalledWith(event, 0, queryClient);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
  });

  it('DND (silent): без тоста и попапа, инвалидация идёт только через общий батчер (#1142, #1431)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    const { queryClient } = mount();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    sink?.dispatched({ ...snap(3), silent: true }, 0);

    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
    expect(notifyDesktopJournal).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('прочтение беседы на другом устройстве гасит тост до watermark (#771)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    mount();
    sink?.dispatched({ ...snap(4), messageSeq: 3 }, 0);
    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);

    sink?.messagesRead({ conversationId: CONV, upToSeq: 5 });
    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
  });

  it('watermark ниже сообщения тоста — более новое остаётся (#771)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    mount();
    sink?.dispatched({ ...snap(5), messageSeq: 3 }, 0);

    sink?.messagesRead({ conversationId: CONV, upToSeq: 0 });
    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);
  });

  it('notification.read с id гасит тост точечно и шлёт urgent:<id> в PWA (#771, #1624)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    vi.mocked(dismissPwaNotifications).mockClear();
    mount();
    sink?.dispatched(snap(6), 0);
    sink?.read({ userId: ME, sourceId: CONV, notificationIds: ['n6'] });
    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
    expect(dismissPwaNotifications).toHaveBeenCalledWith(['urgent:n6']);
  });

  it('уже прочитанное (read-курсор) не всплывает и не дублирует инвалидацию (#771, #1431)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    const { queryClient } = mount();
    queryClient.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONV, myLastReadSeq: 5 }],
      nextCursor: null,
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    sink?.dispatched({ ...snap(7), messageSeq: 3 }, 0);

    expect(useNotificationsToastStore.getState().personal).toHaveLength(0);
    expect(notifyDesktopJournal).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('задача/письмо с messageSeq: 0 не глушатся (#771, регрессия)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    mount();
    sink?.dispatched(
      {
        ...snap(8),
        kind: 'letter.arrived',
        priority: 'medium',
        conversationId: null,
        sourceId: 'letter-1',
        messageSeq: 0,
      },
      0,
    );

    expect(useNotificationsToastStore.getState().actions.count).toBe(1);
    expect(notifyDesktopJournal).not.toHaveBeenCalled();
  });

  it('правка прочитанного сообщения не глушится read-гейтом (#771)', () => {
    vi.mocked(isDesktopShell).mockReturnValue(false);
    const { queryClient } = mount();
    queryClient.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONV, myLastReadSeq: 5 }],
      nextCursor: null,
    });
    sink?.dispatched(
      {
        ...snap(9),
        kind: 'chat.message_edited',
        priority: 'high',
        messageSeq: 3,
        sourceUpdatedAt: '2026-12-01T10:00:00.000Z',
      },
      0,
    );

    expect(useNotificationsToastStore.getState().personal).toHaveLength(1);
  });

  it('notification.read гасит тосты сущности при sourceType !== conversation и не сносит беседу (#1624)', () => {
    mount();
    const letterId = '77777777-7777-4777-8777-777777777777';
    useNotificationsToastStore.setState({
      personal: [
        {
          key: 'k-letter',
          snapshot: { ...snap(1), sourceType: 'letter', sourceId: letterId, conversationId: null },
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
        },
        {
          key: 'k-conv',
          snapshot: {
            ...snap(2),
            sourceType: 'conversation',
            sourceId: CONV,
            conversationId: CONV,
          },
          count: 1,
          attempt: 0,
          addedAt: Date.now(),
        },
      ],
    });

    // Частичное чтение беседы не должно безусловно сносить все тосты беседы.
    sink?.read({ userId: 'u1', sourceId: CONV, sourceType: 'conversation', notificationIds: null });
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual([
      'k-letter',
      'k-conv',
    ]);

    // Прочтение письма гасит все тосты этого письма и шлёт точный тег в PWA.
    vi.mocked(dismissPwaNotifications).mockClear();
    sink?.read({ userId: 'u1', sourceId: letterId, sourceType: 'letter', notificationIds: null });
    expect(useNotificationsToastStore.getState().personal.map((t) => t.key)).toEqual(['k-conv']);
    expect(dismissPwaNotifications).toHaveBeenCalledWith([`letter:${letterId}`]);
  });

  it('размонтирование снимает синк', () => {
    const { unmount } = mount();
    unmount();
    expect(registerNotificationSink).toHaveBeenCalledWith(null);
  });
});
