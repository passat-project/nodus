// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessagePin, Paginated } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { useBatchDeleteMessages, useDeleteMessage } from './delete-message-mutations.js';
import { resetDeletedMessagesState } from './deleted-messages-state.js';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../api-client.js', () => ({ api: apiMock }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const CONV = '00000000-0000-4000-8000-000000000301';
const MSG = '00000000-0000-4000-8000-000000000302';
const AUTHOR = '00000000-0000-4000-8000-000000000303';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMessage(id: string): ChatMessage {
  return {
    id,
    conversationId: CONV,
    seq: 1,
    clientMessageId: id,
    kind: 'text',
    text: 'Закреплённое сообщение',
    textFormat: 'plain',
    author: { id: AUTHOR, displayName: 'Сотрудник', avatarUrl: null },
    createdAt: '2026-12-30T10:00:00.000Z',
    editedAt: null,
    deletedAt: null,
    readAt: null,
    mentionedUserIds: [],
    linkPreview: null,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    forwardedFrom: null,
    attachments: [],
    reactions: [],
    pinned: true,
    urgent: false,
    favorited: false,
    readBy: [],
    poll: null,
    block: null,
  } as unknown as ChatMessage;
}

function makePin(id: string): MessagePin {
  return {
    message: makeMessage(id),
    pinnedBy: { id: AUTHOR, displayName: 'Сотрудник', avatarUrl: null },
    pinnedAt: '2026-12-30T10:01:00.000Z',
  };
}

describe('delete-message-mutations — оптимистичная очистка и откат кэша закрепов (#2060)', () => {
  afterEach(() => {
    apiMock.mockReset();
    resetDeletedMessagesState();
  });

  function setupClient() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [makeMessage(MSG)],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV), {
      items: [makePin(MSG)],
      nextCursor: null,
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    return { qc, wrapper };
  }

  it('useDeleteMessage оптимистично убирает закреп ДО ответа сервера и откатывает его при ошибке', async () => {
    const req = deferred<undefined>();
    apiMock.mockReturnValueOnce(req.promise);
    const { qc, wrapper } = setupClient();
    const { result } = renderHook(() => useDeleteMessage(), { wrapper });

    act(() => {
      result.current.mutate({ conversationId: CONV, messageId: MSG });
    });

    // До ответа сервера закреп уже исчез из кэша (I4).
    await waitFor(() => {
      expect(qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items).toEqual([]);
    });

    act(() => {
      req.reject(new Error('network'));
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(
      qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items.map((p) => p.message.id),
    ).toEqual([MSG]);
  });

  it('useBatchDeleteMessages оптимистично убирает закреп ДО ответа сервера и откатывает его при ошибке', async () => {
    const req = deferred<unknown>();
    apiMock.mockReturnValueOnce(req.promise);
    const { qc, wrapper } = setupClient();
    const { result } = renderHook(() => useBatchDeleteMessages(), { wrapper });

    act(() => {
      result.current.mutate({ conversationId: CONV, messageIds: [MSG] });
    });

    // До ответа сервера закреп уже исчез из кэша (I4).
    await waitFor(() => {
      expect(qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items).toEqual([]);
    });

    act(() => {
      req.reject(new Error('network'));
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(
      qc.getQueryData<Paginated<MessagePin>>(chatKeys.pins(CONV))?.items.map((p) => p.message.id),
    ).toEqual([MSG]);
  });
});
