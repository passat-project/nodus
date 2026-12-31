// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatUnreadSummary,
  type ReadConversationResult,
  type UnreadBuckets,
} from '@nodus/contracts';

import type { ReactNode } from 'react';

import { useAuthStore } from '../auth-store.js';
import { notificationsKeys } from '../notifications-keys.js';
import { chatKeys } from './chat-keys.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import { computeUnreadBadge, formatUnreadTitle, useUnreadTitle } from './unread-title.js';

/**
 * ЦЕПОЧКА бейджа (#254, #409, #1127, #1425, #2081): title и бейдж оболочки считаются
 * из настраиваемой сводки `summary.taskbar` (столбец «Панель задач» матрицы категорий),
 * без «вечных» просрочек задач/писем с левой рейки. Поддерживаются 3 действенных уровня:
 * `urgent` → молния, `important` → красный счётчик, `normal` → спокойный серый счётчик;
 * `quiet` не зажигает бейдж. При выключенном модуле уведомлений (I10) — откат на `chat.total`.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';

const b = (normal: number, important = 0, urgent = 0): UnreadBuckets => ({
  urgent,
  important,
  normal,
  quiet: 0,
});

const summary = (chats = 0, projects = 0, important = 0, urgent = 0): ChatUnreadSummary => ({
  chats: b(chats, important, urgent),
  projects: b(projects),
  total: b(chats + projects, important, urgent),
});

const receipt = (
  unreadCount: number,
  upToSeq: number,
  lastSeq = 20,
  unread: UnreadBuckets = b(unreadCount),
): ReadConversationResult => ({
  upToSeq,
  lastSeq,
  unreadCount,
  unread,
});

function withClient(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  delete window.nodusDesktop;
  document.title = 'Nodus';
  useAuthStore.setState({ user: null });
});

describe('цепочка бейджа непрочитанных', () => {
  it('считает бейдж и title из summary.taskbar по трём уровням urgent → important → normal (#2081)', async () => {
    const setUnreadBadge = vi.fn(async () => undefined);
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(notificationsKeys.summary(), {
      attention: 5,
      urgent: 0,
      high: 2,
      medium: 3,
      low: 1,
      taskbar: { urgent: 0, important: 0, normal: 4, quiet: 2 },
    });

    const { unmount } = renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(document.title).toBe('(4) Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(4, 'normal');

    // Появляется важное (личка / @упоминание) — красный перекрывает серый.
    act(() => {
      qc.setQueryData(notificationsKeys.summary(), {
        attention: 6,
        urgent: 0,
        high: 3,
        medium: 3,
        low: 1,
        taskbar: { urgent: 0, important: 2, normal: 4, quiet: 2 },
      });
    });
    await waitFor(() => expect(document.title).toBe('(2) Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(2, 'important');

    // Появляется срочное (молния) — перекрывает красный счётчик.
    act(() => {
      qc.setQueryData(notificationsKeys.summary(), {
        attention: 7,
        urgent: 1,
        high: 3,
        medium: 3,
        low: 1,
        taskbar: { urgent: 1, important: 2, normal: 4, quiet: 2 },
      });
    });
    await waitFor(() => expect(document.title).toBe('⚡ Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(1, 'urgent');

    // Остались только тихие (quiet) — бейдж гаснет.
    act(() => {
      qc.setQueryData(notificationsKeys.summary(), {
        attention: 0,
        urgent: 0,
        high: 0,
        medium: 0,
        low: 5,
        taskbar: { urgent: 0, important: 0, normal: 0, quiet: 5 },
      });
    });
    await waitFor(() => expect(document.title).toBe('Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(null, null);

    unmount();
  });

  it('при выключенном модуле notifications (I10) откатывается на сводку Мессенджера (#2081)', async () => {
    const setUnreadBadge = vi.fn(async () => undefined);
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];
    useAuthStore.setState({
      user: {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'user@nodus.local',
        displayName: 'Иван',
        role: 'employee',
        modules: ['chat'],
      } as never,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        {
          id: CONV,
          type: 'direct',
          project: null,
          unreadCount: 3,
          unread: b(0, 3),
          snoozed: false,
        },
        { id: OTHER, type: 'direct', project: null, unreadCount: 0, unread: b(0), snoozed: false },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), summary(0, 0, 3));

    const { unmount } = renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(document.title).toBe('(3) Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(3, 'important');

    await act(async () => {
      await applyReadReceipt(qc, CONV, receipt(0, 20, 20, EMPTY_UNREAD_BUCKETS));
    });
    await waitFor(() => expect(document.title).toBe('Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(null, null);

    unmount();
  });

  it('чистые функции computeUnreadBadge и formatUnreadTitle покрывают все уровни и граничные случаи', () => {
    expect(computeUnreadBadge([undefined, EMPTY_UNREAD_BUCKETS])).toBeNull();
    expect(computeUnreadBadge([{ urgent: 0, important: 0, normal: 0, quiet: 10 }])).toBeNull();
    expect(computeUnreadBadge([{ urgent: 0, important: 0, normal: 7, quiet: 10 }])).toEqual({
      count: 7,
      priority: 'normal',
    });
    expect(computeUnreadBadge([{ urgent: 0, important: 4, normal: 50, quiet: 0 }])).toEqual({
      count: 4,
      priority: 'important',
    });
    expect(
      computeUnreadBadge([
        { urgent: 2, important: 4, normal: 10, quiet: 0 },
        { urgent: 1, important: 0, normal: 0, quiet: 0 },
      ]),
    ).toEqual({ count: 3, priority: 'urgent' });
    expect(formatUnreadTitle(null)).toBe('Nodus');
    expect(formatUnreadTitle({ count: 5, priority: 'normal' })).toBe('(5) Nodus');
    expect(formatUnreadTitle({ count: 5, priority: 'important' })).toBe('(5) Nodus');
    expect(formatUnreadTitle({ count: 2, priority: 'urgent' })).toBe('⚡ Nodus');
  });

  it('гасит только прочитанную беседу и её вкладку сводки', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        { id: CONV, type: 'direct', project: null, unreadCount: 4, unread: b(4), snoozed: false },
        { id: OTHER, type: 'task', project: null, unreadCount: 2, unread: b(2), snoozed: false },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), summary(4, 2));

    await applyReadReceipt(qc, CONV, receipt(0, 20));

    expect(
      qc.getQueryData<{ items: { id: string; unreadCount: number }[] }>(chatKeys.conversations())
        ?.items,
    ).toEqual([
      {
        id: CONV,
        type: 'direct',
        project: null,
        unreadCount: 0,
        unread: EMPTY_UNREAD_BUCKETS,
        snoozed: false,
        myLastReadSeq: 20,
      },
      {
        id: OTHER,
        type: 'task',
        project: null,
        unreadCount: 2,
        unread: b(2),
        snoozed: false,
      },
    ]);
    expect(qc.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 2));
  });

  it('snoozed-беседа при прочтении теряет отметку и вычитается из сводки как обычная (#1960)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        { id: CONV, type: 'direct', project: null, unreadCount: 4, unread: b(4), snoozed: true },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), summary(4));

    await applyReadReceipt(qc, CONV, receipt(0, 20));

    expect(qc.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0));
    expect(
      qc.getQueryData<{ items: { snoozed: boolean }[] }>(chatKeys.conversations())?.items[0]
        ?.snoozed,
    ).toBe(false);
  });

  it('двигает myLastReadSeq на upToSeq и только вперёд (#845)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        {
          id: CONV,
          type: 'direct',
          project: null,
          unreadCount: 2,
          unread: b(2),
          snoozed: false,
          myLastReadSeq: 10,
        },
        {
          id: OTHER,
          type: 'task',
          project: null,
          unreadCount: 1,
          unread: b(1),
          snoozed: false,
          myLastReadSeq: 4,
        },
      ],
    });

    await applyReadReceipt(qc, CONV, receipt(0, 12));
    expect(
      qc.getQueryData<{ items: { id: string; unreadCount: number; myLastReadSeq: number }[] }>(
        chatKeys.conversations(),
      )?.items,
    ).toEqual([
      {
        id: CONV,
        type: 'direct',
        project: null,
        unreadCount: 0,
        unread: EMPTY_UNREAD_BUCKETS,
        snoozed: false,
        myLastReadSeq: 12,
      },
      {
        id: OTHER,
        type: 'task',
        project: null,
        unreadCount: 1,
        unread: b(1),
        snoozed: false,
        myLastReadSeq: 4,
      },
    ]);

    // Отставшая квитанция (видимое окно выше прежнего знака) не откатывает.
    await applyReadReceipt(qc, CONV, receipt(0, 9));
    expect(
      qc.getQueryData<{ items: { id: string; myLastReadSeq: number }[] }>(chatKeys.conversations())
        ?.items[0]?.myLastReadSeq,
    ).toBe(12);
  });
});
