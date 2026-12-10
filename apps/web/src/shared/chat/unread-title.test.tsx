// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatUnreadSummary,
  type ReadConversationResult,
  type UnreadBuckets,
} from '@nodus/contracts';

import type { ReactNode } from 'react';

import { chatKeys } from './chat-keys.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import { useUnreadTitle } from './unread-title.js';

/**
 * ЦЕПОЧКА бейджа (#254, #409, #1127): title считается из ТОЧНОЙ сводки
 * непрочитанных (не первой страницы списка); подтверждение квитанции прочтения
 * обязано уменьшить сводку немедленно — на остаток из ответа сервера.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';

const b = (normal: number): UnreadBuckets => ({ urgent: 0, important: 0, normal, quiet: 0 });

const summary = (chats = 0, tasks = 0, letters = 0, projects = 0): ChatUnreadSummary => ({
  chats: b(chats),
  projects: b(projects),
  tasks: b(tasks),
  letters: b(letters),
  total: b(chats + projects + tasks + letters),
});

const receipt = (unreadCount: number, upToSeq: number, lastSeq = 20): ReadConversationResult => ({
  upToSeq,
  lastSeq,
  unreadCount,
  unread: b(unreadCount),
});

function withClient(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('цепочка бейджа непрочитанных', () => {
  it('квитанция гасит сводку; title обновляется из неё', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        { id: CONV, type: 'direct', project: null, unreadCount: 3, unread: b(3), snoozed: false },
        { id: OTHER, type: 'direct', project: null, unreadCount: 0, unread: b(0), snoozed: false },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), summary(3));

    const { result } = renderHook(() => useUnreadTitle(), { wrapper: withClient(qc) });
    await waitFor(() => expect(document.title).toBe('(3) Nodus'));

    await act(async () => {
      await applyReadReceipt(qc, CONV, receipt(0, 20));
    });
    await waitFor(() => expect(result.current).toBeUndefined());
    await waitFor(() => expect(document.title).toBe('Nodus'));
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
});
