// @vitest-environment jsdom
import { Activity, useRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ChatMessage } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SurfaceVisibilityProvider } from '../lib/surface-visibility.js';
import { useLocalReadSeq } from './use-local-read-seq.js';
import { useUnreadDivider } from './use-unread-divider.js';
import { createReadReceiptScheduler } from './viewport-read-scheduler.js';

function makeMsg(id: string, seq: number, authorId = 'u-other'): ChatMessage {
  return {
    id,
    conversationId: 'c1',
    authorId,
    author: { id: authorId, displayName: 'Собеседник', avatarUrl: null },
    body: `Текст ${seq}`,
    textFormat: 'plain',
    kind: 'message',
    seq,
    createdAt: '2026-12-29T00:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    threadLastReplyAt: null,
    attachments: [],
    reactions: [],
    readAt: null,
    readBy: [],
    mentions: [],
    poll: null,
    forwardedFrom: null,
    pinned: false,
    clientMessageId: `cm-${seq}`,
  } as unknown as ChatMessage;
}

function UnreadProbe({
  items,
  unreadCount,
  serverReadSeq,
}: {
  items: readonly ChatMessage[];
  unreadCount: number;
  serverReadSeq: number | null;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const { localReadSeq } = useLocalReadSeq({ items, viewportRef, enabled: true });
  const { dividerId } = useUnreadDivider({
    items,
    unreadCount,
    serverReadSeq,
    localReadSeq,
    meId: 'u-me',
    viewportRef,
    enabled: true,
  });

  return (
    <div ref={viewportRef}>
      <span data-testid="divider">{dividerId ?? 'none'}</span>
      <span data-testid="local-read">{localReadSeq ?? 'null'}</span>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Р8 (#1992): автопрочтение без холостых POST /read и плашка «Непрочитанные» при возврате', () => {
  it('createReadReceiptScheduler с initialAckedSeq не шлёт холостой POST /read на уже подтверждённый seq', () => {
    let persistedAcked = 0;
    const send = vi.fn((seq: number, done: (ok: boolean) => void) => {
      done(true);
    });

    const first = createReadReceiptScheduler({
      send,
      canRead: () => true,
      initialAckedSeq: persistedAcked,
      onAcked: (seq) => {
        persistedAcked = seq;
      },
    });
    first.observe(10, { immediate: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(persistedAcked).toBe(10);
    first.dispose();

    // Имитация возврата вкладки из `<Activity mode="hidden">`: новый планировщик с initialAckedSeq=10.
    const second = createReadReceiptScheduler({
      send,
      canRead: () => true,
      initialAckedSeq: persistedAcked,
      onAcked: (seq) => {
        persistedAcked = seq;
      },
    });
    second.observe(10, { immediate: true });
    expect(send).toHaveBeenCalledTimes(1); // холостого POST /read нет!
    second.observe(11, { immediate: true });
    expect(send).toHaveBeenCalledTimes(2); // новое сообщение 11 ушло штатно!
    second.dispose();
  });

  it('при приходе чужих сообщений, пока вкладка скрыта в <Activity>, возврат ставит плашку и не сдвигает localReadSeq синхронно', () => {
    const client = new QueryClient();
    const initial = [makeMsg('m1', 1), makeMsg('m2', 2)];
    const withIncoming = [...initial, makeMsg('m3', 3), makeMsg('m4', 4)];

    const renderView = (visible: boolean, items: readonly ChatMessage[], unreadCount: number) => (
      <QueryClientProvider client={client}>
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <SurfaceVisibilityProvider visible={visible}>
            <UnreadProbe items={items} unreadCount={unreadCount} serverReadSeq={2} />
          </SurfaceVisibilityProvider>
        </Activity>
      </QueryClientProvider>
    );

    const { rerender } = render(renderView(true, initial, 0));
    expect(screen.getByTestId('divider').textContent).toBe('none');
    expect(screen.getByTestId('local-read').textContent).toBe('null');

    // Скрываем вкладку и получаем 2 новых чужих сообщения в фоне.
    act(() => {
      rerender(renderView(false, initial, 0));
    });
    act(() => {
      rerender(renderView(false, withIncoming, 2));
    });

    // Возвращаемся на вкладку: плашка встала над первым пришедшим в фоне сообщением (m3),
    // а синхронный localReadSeq НЕ прыгнул до 4!
    act(() => {
      rerender(renderView(true, withIncoming, 2));
    });
    expect(screen.getByTestId('divider').textContent).toBe('m3');
    expect(screen.getByTestId('local-read').textContent).toBe('null');
  });
});
