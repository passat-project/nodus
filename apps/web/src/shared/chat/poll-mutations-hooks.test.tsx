// @vitest-environment jsdom
import type { ChatMessage, PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiMock, apiBlobMock, toastMock } = vi.hoisted(() => ({
  apiMock: vi.fn<(path: string, options?: unknown) => Promise<unknown>>(),
  apiBlobMock: vi.fn<(path: string) => Promise<{ blob: Blob; fileName: string | null }>>(),
  toastMock: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('../api-client.js', () => ({ api: apiMock, apiBlob: apiBlobMock }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { chatKeys } from './chat-keys.js';
import {
  usePollAddOption,
  usePollClose,
  usePollEdit,
  usePollExport,
  usePollVote,
  usePollVoters,
  usePollWithdraw,
} from './poll-mutations.js';

const CONV = '55555555-5555-4555-8555-555555555555';
const MESSAGE = '44444444-4444-4444-8444-444444444444';
const OPTION_A = '11111111-1111-4111-8111-111111111111';
const OPTION_B = '22222222-2222-4222-8222-222222222222';

function poll(overrides: Partial<PollView> = {}): PollView {
  return {
    pollId: '33333333-3333-4333-8333-333333333333',
    question: 'Где обедаем?',
    options: [
      { id: OPTION_A, text: 'Столовая', votes: 0, mine: false },
      { id: OPTION_B, text: 'Кафе', votes: 0, mine: false },
    ],
    multiple: false,
    anonymous: false,
    revote: true,
    closesAt: null,
    closedAt: null,
    closed: false,
    totalVoters: 0,
    totalVotes: 0,
    resultsVisible: false,
    membersCount: 5,
    myOptionIds: [],
    canVote: true,
    canClose: false,
    canEdit: false,
    canExport: false,
    ...overrides,
  };
}

function message(value: PollView): ChatMessage {
  return {
    id: MESSAGE,
    conversationId: CONV,
    seq: 1,
    clientMessageId: 'poll-1',
    author: { id: 'u1', displayName: 'Анна', avatarUrl: null },
    text: value.question,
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
    kind: 'poll',
    block: null,
    poll: value,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
}

function setup(initial: PollView = poll()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(chatKeys.messages(CONV), { items: [message(initial)], nextCursor: null });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

function cachedPoll(client: QueryClient): PollView | null {
  const data = client.getQueryData<{ items: ChatMessage[] }>(chatKeys.messages(CONV));
  return data?.items[0]?.poll ?? null;
}
beforeEach(() => {
  toastMock.error.mockClear();
  toastMock.success.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('мутации опроса (#1121)', () => {
  it('голос: POST, серверная версия заменяет прогноз', async () => {
    const server = message(
      poll({
        options: [
          { id: OPTION_A, text: 'Столовая', votes: 1, mine: true },
          { id: OPTION_B, text: 'Кафе', votes: 0, mine: false },
        ],
        totalVoters: 1,
        totalVotes: 1,
        myOptionIds: [OPTION_A],
        resultsVisible: true,
      }),
    );
    apiMock.mockResolvedValue(server);
    const { client, wrapper } = setup();

    const { result } = renderHook(() => usePollVote(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE, optionIds: [OPTION_A] });
    });

    expect(apiMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/vote`,
      { method: 'POST', body: { optionIds: [OPTION_A] } },
    );
    expect(cachedPoll(client)?.options[0]?.votes).toBe(1);
  });

  it('голос: ошибка — откат кэша и сообщение', async () => {
    apiMock.mockRejectedValue(new Error('network'));
    const { client, wrapper } = setup();

    const { result } = renderHook(() => usePollVote(CONV), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ messageId: MESSAGE, optionIds: [OPTION_A] }),
      ).rejects.toThrow('network');
    });

    expect(cachedPoll(client)?.options[0]?.votes).toBe(0);
    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.voteError);
  });

  it('отмена голоса: DELETE и прогноз без выбора', async () => {
    const voted = poll({
      totalVoters: 1,
      totalVotes: 1,
      myOptionIds: [OPTION_A],
      resultsVisible: true,
      options: [
        { id: OPTION_A, text: 'Столовая', votes: 1, mine: true },
        { id: OPTION_B, text: 'Кафе', votes: 0, mine: false },
      ],
    });
    apiMock.mockResolvedValue(message(poll()));
    const { client, wrapper } = setup(voted);

    const { result } = renderHook(() => usePollWithdraw(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE });
    });

    expect(apiMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/vote`,
      { method: 'DELETE' },
    );
    expect(cachedPoll(client)?.myOptionIds).toEqual([]);
    expect(cachedPoll(client)?.totalVoters).toBe(0);
  });

  it('отмена голоса: ошибка — откат и сообщение', async () => {
    const voted = poll({ totalVoters: 1, myOptionIds: [OPTION_A] });
    apiMock.mockRejectedValue(new Error('network'));
    const { wrapper } = setup(voted);

    const { result } = renderHook(() => usePollWithdraw(CONV), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ messageId: MESSAGE })).rejects.toThrow();
    });

    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.withdrawError);
  });

  it('свой вариант: POST, серверная версия и уведомление', async () => {
    const server = message(
      poll({
        options: [
          { id: OPTION_A, text: 'Столовая', votes: 0, mine: false },
          { id: OPTION_B, text: 'Кафе', votes: 0, mine: false },
          { id: 'new', text: 'Пиццерия', votes: 0, mine: false },
        ],
      }),
    );
    apiMock.mockResolvedValue(server);
    const { client, wrapper } = setup();

    const { result } = renderHook(() => usePollAddOption(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE, text: 'Пиццерия' });
    });

    expect(apiMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/options`,
      { method: 'POST', body: { text: 'Пиццерия' } },
    );
    expect(cachedPoll(client)?.options).toHaveLength(3);
    expect(toastMock.success).toHaveBeenCalledWith(ui.chat.poll.addOptionAdded);
  });

  it('свой вариант: ошибка — сообщение', async () => {
    apiMock.mockRejectedValue(new Error('duplicate'));
    const { wrapper } = setup();

    const { result } = renderHook(() => usePollAddOption(CONV), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ messageId: MESSAGE, text: 'Пиццерия' }),
      ).rejects.toThrow();
    });

    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.addOptionError);
  });

  it('завершение: POST, прогноз «закрыт», ошибка откатывается', async () => {
    apiMock.mockResolvedValue(
      message(poll({ closed: true, closedAt: '2026-12-01T11:00:00.000Z' })),
    );
    const { client, wrapper } = setup();

    const { result } = renderHook(() => usePollClose(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE });
    });

    expect(apiMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/close`,
      { method: 'POST' },
    );
    expect(cachedPoll(client)?.closed).toBe(true);

    apiMock.mockRejectedValue(new Error('forbidden'));
    const second = setup();
    const closed = renderHook(() => usePollClose(CONV), { wrapper: second.wrapper });
    await act(async () => {
      await expect(closed.result.current.mutateAsync({ messageId: MESSAGE })).rejects.toThrow();
    });
    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.closeError);
  });

  it('правка: PATCH с телом, ошибка — сообщение', async () => {
    apiMock.mockResolvedValue(message(poll({ question: 'Где обедаем сегодня?' })));
    const { client, wrapper } = setup();

    const { result } = renderHook(() => usePollEdit(CONV), { wrapper });
    const body = {
      question: 'Где обедаем сегодня?',
      options: ['Столовая', 'Кафе'],
      multiple: false,
      anonymous: false,
      revote: true,
      closesAt: null,
    };
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE, body });
    });

    expect(apiMock).toHaveBeenCalledWith(`/chat/conversations/${CONV}/messages/${MESSAGE}/poll`, {
      method: 'PATCH',
      body,
    });
    expect(cachedPoll(client)?.question).toBe('Где обедаем сегодня?');

    apiMock.mockRejectedValue(new Error('voted'));
    const second = setup();
    const failed = renderHook(() => usePollEdit(CONV), { wrapper: second.wrapper });
    await act(async () => {
      await expect(
        failed.result.current.mutateAsync({ messageId: MESSAGE, body }),
      ).rejects.toThrow();
    });
    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.editError);
  });

  it('кто голосовал: запрос уходит только при включённом окне', async () => {
    apiMock.mockResolvedValue({ items: [], total: 0 });
    const { wrapper } = setup();

    const idle = renderHook(() => usePollVoters(CONV, MESSAGE, false), { wrapper });
    expect(idle.result.current.fetchStatus).toBe('idle');

    const { result } = renderHook(() => usePollVoters(CONV, MESSAGE, true), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ items: [], total: 0 }));
    expect(apiMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/voters`,
    );
  });

  it('выгрузка Excel: файл сохраняется с именем из ответа', async () => {
    apiBlobMock.mockResolvedValue({ blob: new Blob(['xlsx']), fileName: 'Опрос.xlsx' });
    Object.defineProperty(URL, 'createObjectURL', {
      writable: true,
      value: vi.fn(() => 'blob:poll'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { writable: true, value: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { wrapper } = setup();

    const { result } = renderHook(() => usePollExport(CONV), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ messageId: MESSAGE });
    });

    expect(apiBlobMock).toHaveBeenCalledWith(
      `/chat/conversations/${CONV}/messages/${MESSAGE}/poll/export.xlsx`,
    );
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('выгрузка Excel: ошибка — сообщение', async () => {
    apiBlobMock.mockRejectedValue(new Error('forbidden'));
    const { wrapper } = setup();

    const { result } = renderHook(() => usePollExport(CONV), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ messageId: MESSAGE })).rejects.toThrow();
    });
    expect(toastMock.error).toHaveBeenCalledWith(ui.chat.poll.exportError);
  });
});
