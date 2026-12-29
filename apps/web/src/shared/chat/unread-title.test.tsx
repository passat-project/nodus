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

import { calendarKeys } from '../calendar/calendar-keys.js';
import { lettersKeys } from '../api/letters-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { chatKeys } from './chat-keys.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import {
  computeUnreadBadge,
  formatUnreadTitle,
  setBrowserDocumentTitleOverride,
  useUnreadTitle,
} from './unread-title.js';

/**
 * ЦЕПОЧКА бейджа (#254, #409, #1127, #1425): title и бейдж оболочки считаются
 * из единых 4-уровневых счётчиков `UnreadBuckets` всех рабочих модулей.
 * Только 2 старших уровня (`urgent` → молния, `important` → красный счётчик);
 * `normal` и `quiet` не зажигают бейдж.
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
  setBrowserDocumentTitleOverride(null);
  document.title = 'Nodus';
});

describe('цепочка бейджа непрочитанных', () => {
  it('квитанция гасит сводку; title и бейдж оболочки обновляются по important (#1425)', async () => {
    const setUnreadBadge = vi.fn(async () => undefined);
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];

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
    expect(setUnreadBadge).toHaveBeenCalledWith(3, 'important');

    await act(async () => {
      await applyReadReceipt(qc, CONV, receipt(0, 20, 20, EMPTY_UNREAD_BUCKETS));
    });
    await waitFor(() => expect(document.title).toBe('Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(null, null);

    unmount();
  });

  it('серые (normal) и тихие (quiet) события не зажигают бейдж и title (#1425)', async () => {
    const setUnreadBadge = vi.fn(async () => undefined);
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.unreadSummary(), summary(66));
    qc.setQueryData(tasksKeys.counters(), {
      actionRequired: 12,
      buckets: { urgent: 0, important: 0, normal: 12, quiet: 5 },
    });

    renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(setUnreadBadge).toHaveBeenCalledWith(null, null));
    expect(document.title).toBe('Nodus');
  });

  it('суммирует important по всем модулям и отдаёт приоритет urgent-молнии (#1425)', async () => {
    const setUnreadBadge = vi.fn(async () => undefined);
    window.nodusDesktop = { setUnreadBadge } as unknown as Window['nodusDesktop'];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.unreadSummary(), summary(10, 0, 2));
    qc.setQueryData(tasksKeys.counters(), {
      actionRequired: 3,
      buckets: { urgent: 0, important: 3, normal: 7, quiet: 0 },
    });
    qc.setQueryData(lettersKeys.counters(), {
      actionRequired: 1,
      newIncoming: 0,
      buckets: { urgent: 0, important: 1, normal: 4, quiet: 0 },
    });
    qc.setQueryData(projectsKeys.counters(), {
      actionRequired: 1,
      buckets: { urgent: 0, important: 1, normal: 2, quiet: 0 },
    });
    qc.setQueryData(calendarKeys.counters(), {
      invitations: 1,
      requests: 0,
      canReviewRequests: false,
      buckets: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });

    const { unmount } = renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(document.title).toBe('(8) Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(8, 'important');

    // Появляется срочное (urgent) в задачах — молния перекрывает красный счётчик.
    act(() => {
      qc.setQueryData(tasksKeys.counters(), {
        actionRequired: 4,
        buckets: { urgent: 1, important: 3, normal: 7, quiet: 0 },
      });
    });
    await waitFor(() => expect(document.title).toBe('⚡ Nodus'));
    expect(setUnreadBadge).toHaveBeenLastCalledWith(1, 'urgent');

    unmount();
    expect(document.title).toBe('Nodus');
    expect(setUnreadBadge).toHaveBeenLastCalledWith(null, null);
  });

  it('чистые функции computeUnreadBadge и formatUnreadTitle покрывают граничные случаи', () => {
    expect(computeUnreadBadge([undefined, EMPTY_UNREAD_BUCKETS])).toBeNull();
    expect(computeUnreadBadge([{ urgent: 0, important: 0, normal: 50, quiet: 10 }])).toBeNull();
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

  it('snoozed-беседа не вычитается из сводки (её там не было)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        { id: CONV, type: 'direct', project: null, unreadCount: 4, unread: b(4), snoozed: true },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), summary(0));

    await applyReadReceipt(qc, CONV, receipt(0, 20));

    expect(qc.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0));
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

  it('setBrowserDocumentTitleOverride защищает заголовок вкладки документа от перебивания счётчиком (#2012)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.unreadSummary(), summary(0, 0, 5));

    const { unmount } = renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(document.title).toBe('(5) Nodus'));

    act(() => {
      setBrowserDocumentTitleOverride('Спецификация.pdf');
    });
    await waitFor(() => expect(document.title).toBe('Спецификация.pdf — Nodus'));

    act(() => {
      setBrowserDocumentTitleOverride(null);
    });
    await waitFor(() => expect(document.title).toBe('(5) Nodus'));

    unmount();
  });
});
