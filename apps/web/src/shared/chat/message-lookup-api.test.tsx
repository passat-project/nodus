// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessageLookupResult } from '@nodus/contracts';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

import { api } from '../api-client.js';
import { useMessagesLookup } from './message-lookup-api.js';

function makeMsg(id: string, conversationId: string, text: string): ChatMessage {
  return {
    id,
    conversationId,
    seq: 1,
    clientMessageId: `cm-${id}`,
    author: { id: 'u1', displayName: 'Тест', avatarUrl: null },
    text,
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-30T10:00:00.000Z',
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('useMessagesLookup — placeholderData (#2090)', () => {
  it('удерживает загруженные сообщения той же беседы при расширении ids и сбрасывает при смене беседы', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const msg1 = makeMsg('m1', 'conv-1', 'Первый итог');
    let resolveSecond!: (value: MessageLookupResult) => void;
    vi.mocked(api)
      .mockResolvedValueOnce({ items: [msg1] })
      .mockImplementationOnce(
        () =>
          new Promise<MessageLookupResult>((resolve) => {
            resolveSecond = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<MessageLookupResult>(() => {}));

    const { result, rerender } = renderHook(
      ({ convId, ids }: { convId: string; ids: string[] }) => useMessagesLookup(convId, ids, true),
      { wrapper, initialProps: { convId: 'conv-1', ids: ['m1'] } },
    );

    await waitFor(() => expect(result.current.data?.items).toHaveLength(1));

    // Расширяем список id в той же беседе: пока новый запрос летит, старые сообщения удерживаются.
    rerender({ convId: 'conv-1', ids: ['m1', 'm2'] });
    expect(result.current.data?.items).toEqual([msg1]);

    // Новый ответ пришёл — список обновился.
    const msg2 = makeMsg('m2', 'conv-1', 'Файл итога');
    resolveSecond({ items: [msg1, msg2] });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(2));

    // Смена беседы: данные прежней беседы не подмешиваются.
    rerender({ convId: 'conv-2', ids: ['m3'] });
    expect(result.current.data).toBeUndefined();
  });
});
