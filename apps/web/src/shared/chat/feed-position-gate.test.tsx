// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { useConversationMessages } from './chat-queries.js';
import { useFeedPositionGate } from './feed-position.js';
import { feedPositionFor, useFeedPositionStore } from './feed-position-store.js';
import { ensureOlderPage } from './messages-history.js';

vi.mock('./chat-queries.js', () => ({ useConversationMessages: vi.fn() }));
vi.mock('./messages-history.js', () => ({ ensureOlderPage: vi.fn() }));

const USER = 'u1';
const SCOPE = 'conversation:c1';

const msg = (seq: number): ChatMessage =>
  ({
    id: `m${seq}`,
    conversationId: 'c1',
    seq,
    clientMessageId: `client-m${seq}`,
    author: { id: 'a1', displayName: 'Автор', avatarUrl: null },
    text: `текст ${seq}`,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-01T09:00:00Z',
  }) as ChatMessage;

beforeEach(() => {
  useFeedPositionStore.setState({ byUser: {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useFeedPositionGate — место после перезапуска (кэш пуст)', () => {
  const position = { messageId: 'm50', seq: 50, offset: -12, at: Date.now() };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      QueryClientProvider,
      { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
      children,
    );
  const gate = (saved: typeof position | null) =>
    renderHook(
      () =>
        useFeedPositionGate({
          conversationId: 'c1',
          scope: SCOPE,
          userId: USER,
          position: saved,
          isRow: () => true,
        }),
      { wrapper },
    );
  const cache = (items: ChatMessage[], nextCursor: string | null): void => {
    vi.mocked(useConversationMessages).mockReturnValue({ data: { items, nextCursor } } as never);
  };

  it('место в загруженных — цель готова сразу, без догрузки', () => {
    cache([msg(49), msg(50), msg(51)], 'cursor-49');
    const { result } = gate(position);
    expect(result.current).toMatchObject({ messageId: 'm50', seq: 50, offset: -12 });
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('место старше кэша — историю дотягивает страницами, лента ждёт (скелет)', async () => {
    cache([msg(101), msg(102)], 'cursor-100');
    vi.mocked(ensureOlderPage).mockResolvedValue(true);
    const { result, rerender } = gate(position);
    await act(async () => {});
    expect(result.current).toBeUndefined();
    expect(ensureOlderPage).toHaveBeenCalledTimes(1);

    cache([msg(60), msg(101)], 'cursor-59'); // страница новее места
    rerender();
    await act(async () => {});
    expect(result.current).toBeUndefined();
    expect(ensureOlderPage).toHaveBeenCalledTimes(2);

    cache([msg(50), msg(60), msg(101)], null); // дотянули
    rerender();
    expect(result.current).toMatchObject({ messageId: 'm50', seq: 50 });
    expect(ensureOlderPage).toHaveBeenCalledTimes(2);
  });

  it('дотянули, а сообщение удалено — целью стал ближайший ряд не новее места', () => {
    cache([msg(40), msg(52)], null);
    const { result } = gate(position);
    expect(result.current).toMatchObject({ messageId: 'm40', seq: 40, offset: -12 });
  });

  it('история кончилась, места нет — null: беседа открывается как обычно', () => {
    cache([msg(101)], null);
    const { result } = gate(position);
    expect(result.current).toBeNull();
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('потолок бэкфилла — место снимается, лента открывается как обычно', async () => {
    useFeedPositionStore.getState().save(USER, SCOPE, { messageId: 'm50', seq: 50, offset: -12 });
    cache([msg(101)], 'cursor-100');
    vi.mocked(ensureOlderPage).mockResolvedValue(false);
    const { result } = gate(position);
    for (let attempt = 0; attempt < 61; attempt += 1) await act(async () => {});
    expect(ensureOlderPage).toHaveBeenCalledTimes(60);
    expect(result.current).toBeNull();
    expect(feedPositionFor(USER, SCOPE)).toBeNull();
  });

  it('запрос сообщений упал — null: беседа открывается как обычно, место в хранилище цело', () => {
    useFeedPositionStore.getState().save(USER, SCOPE, { messageId: 'm50', seq: 50, offset: -12 });
    // 403 или постоянный 5xx (#1051): ждать нечего — скелетон не держим.
    vi.mocked(useConversationMessages).mockReturnValue({
      data: undefined,
      isError: true,
    } as never);
    const { result } = gate(position);
    expect(result.current).toBeNull();
    // Отказ сети не доказывает, что место недостижимо: при следующем
    // открытии попробуем снова — место НЕ стирается.
    expect(feedPositionFor(USER, SCOPE)).toMatchObject({ messageId: 'm50', seq: 50 });
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('ошибка фонового обновления на открытой ленте — место из загруженного главнее ошибки', () => {
    // Живой репро (валидатор 2.1): isError при удержанных data давал null —
    // якорь места размонтировался, лента прыгала к непрочитанным и
    // перезаписывала место (st +10 302 px, место seq 982 → 1162).
    vi.mocked(useConversationMessages).mockReturnValue({
      data: { items: [msg(49), msg(50), msg(51)], nextCursor: 'cursor-49' },
      isError: true,
    } as never);
    const { result } = gate(position);
    expect(result.current).toMatchObject({ messageId: 'm50', seq: 50, offset: -12 });
    expect(ensureOlderPage).not.toHaveBeenCalled();
  });

  it('место вне загруженного при ошибке — null без догрузки, место в хранилище цело', () => {
    useFeedPositionStore.getState().save(USER, SCOPE, { messageId: 'm50', seq: 50, offset: -12 });
    vi.mocked(useConversationMessages).mockReturnValue({
      data: { items: [msg(101), msg(102)], nextCursor: 'cursor-100' },
      isError: true,
    } as never);
    const { result } = gate(position);
    expect(result.current).toBeNull();
    // Падающий эндпоинт страницами не дотягиваем: сразу обычное открытие.
    expect(ensureOlderPage).not.toHaveBeenCalled();
    expect(feedPositionFor(USER, SCOPE)).toMatchObject({ messageId: 'm50', seq: 50 });
  });

  it('места нет — null сразу, кэш сообщений не читается', () => {
    cache([msg(1)], null);
    const { result } = gate(null);
    expect(result.current).toBeNull();
    expect(useConversationMessages).toHaveBeenLastCalledWith('');
  });
});
