// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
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

const receipt = (unreadCount: number, upToSeq: number, lastSeq = 20) => ({
  upToSeq,
  lastSeq,
  unreadCount,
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
        { id: CONV, type: 'direct', unreadCount: 3, snoozed: false },
        { id: OTHER, type: 'direct', unreadCount: 0, snoozed: false },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), { chats: 3, entities: 0, total: 3 });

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
        { id: CONV, type: 'direct', unreadCount: 4, snoozed: false },
        { id: OTHER, type: 'task', unreadCount: 2, snoozed: false },
      ],
    });
    qc.setQueryData(chatKeys.unreadSummary(), { chats: 4, entities: 2, total: 6 });

    await applyReadReceipt(qc, CONV, receipt(0, 20));

    expect(
      qc.getQueryData<{ items: { id: string; unreadCount: number }[] }>(chatKeys.conversations())
        ?.items,
    ).toEqual([
      { id: CONV, type: 'direct', unreadCount: 0, snoozed: false, myLastReadSeq: 20 },
      { id: OTHER, type: 'task', unreadCount: 2, snoozed: false },
    ]);
    expect(qc.getQueryData(chatKeys.unreadSummary())).toEqual({
      chats: 0,
      entities: 2,
      total: 2,
    });
  });

  it('snoozed-беседа не вычитается из сводки (её там не было)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [{ id: CONV, type: 'direct', unreadCount: 4, snoozed: true }],
    });
    qc.setQueryData(chatKeys.unreadSummary(), { chats: 0, entities: 0, total: 0 });

    await applyReadReceipt(qc, CONV, receipt(0, 20));

    expect(qc.getQueryData(chatKeys.unreadSummary())).toEqual({ chats: 0, entities: 0, total: 0 });
  });

  it('двигает myLastReadSeq на upToSeq и только вперёд (#845)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), {
      items: [
        { id: CONV, type: 'direct', unreadCount: 2, snoozed: false, myLastReadSeq: 10 },
        { id: OTHER, type: 'task', unreadCount: 1, snoozed: false, myLastReadSeq: 4 },
      ],
    });

    await applyReadReceipt(qc, CONV, receipt(0, 12));
    expect(
      qc.getQueryData<{ items: { id: string; unreadCount: number; myLastReadSeq: number }[] }>(
        chatKeys.conversations(),
      )?.items,
    ).toEqual([
      { id: CONV, type: 'direct', unreadCount: 0, snoozed: false, myLastReadSeq: 12 },
      { id: OTHER, type: 'task', unreadCount: 1, snoozed: false, myLastReadSeq: 4 },
    ]);

    // Отставшая квитанция (видимое окно выше прежнего знака) не откатывает.
    await applyReadReceipt(qc, CONV, receipt(0, 9));
    expect(
      qc.getQueryData<{ items: { id: string; myLastReadSeq: number }[] }>(chatKeys.conversations())
        ?.items[0]?.myLastReadSeq,
    ).toBe(12);
  });
});
