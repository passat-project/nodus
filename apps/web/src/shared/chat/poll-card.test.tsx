// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, PollView, PollVotersResult } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: apiMock, apiBlob: vi.fn() }));

import { PollCard } from './poll-card.js';

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

const OPTION_A = '11111111-1111-4111-8111-111111111111';
const OPTION_B = '22222222-2222-4222-8222-222222222222';

function pollView(overrides: Partial<PollView> = {}): PollView {
  return {
    pollId: '33333333-3333-4333-8333-333333333333',
    question: 'Когда делаем корпоратив',
    options: [
      { id: OPTION_A, text: 'Первый', votes: 0, mine: false },
      { id: OPTION_B, text: 'Второй', votes: 0, mine: false },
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
    membersCount: 10,
    myOptionIds: [],
    canVote: true,
    canClose: false,
    canEdit: false,
    canExport: false,
    canAddOption: true,
    ...overrides,
  };
}

function message(poll: PollView): ChatMessage {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    conversationId: '55555555-5555-4555-8555-555555555555',
    seq: 1,
    clientMessageId: 'poll-1',
    author: { id: 'u1', displayName: 'Анна Ночная', avatarUrl: null },
    text: '',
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
    poll,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
}

function renderCard(
  poll: PollView,
  voters: PollVotersResult = { items: [], total: 0 },
  onClient?: (client: QueryClient) => void,
): ChatMessage {
  const chat = message(poll);
  apiMock.mockImplementation((path: string) =>
    Promise.resolve(path.endsWith('/poll/voters') ? voters : chat),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  onClient?.(client);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  render(createElement(PollCard, { message: chat }), { wrapper });
  return chat;
}

describe('опрос: голос без переголосования (#1121)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('один выбор без переголосования: клик только выбирает, голос — кнопкой', async () => {
    renderCard(pollView({ revote: false }));

    const voteButton = screen.getByRole('button', { name: ui.chat.poll.vote });
    expect((voteButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Первый' }).getAttribute('aria-checked')).toBe('true');
    expect((voteButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(voteButton);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ method: 'POST', body: { optionIds: [OPTION_A] } }),
    );
  });

  it('смена выбора до отправки заменяет вариант, а не добавляет второй', () => {
    renderCard(pollView({ revote: false }));

    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Второй' }));

    expect(screen.getByRole('radio', { name: 'Первый' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(screen.getByRole('radio', { name: 'Второй' }).getAttribute('aria-checked')).toBe('true');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('переголосование разрешено: клик по варианту голосует сразу, кнопки нет', async () => {
    renderCard(pollView());

    expect(screen.queryByRole('button', { name: ui.chat.poll.vote })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ body: { optionIds: [OPTION_A] } }),
    );
  });

  it('несколько вариантов: кнопка отправляет весь набор выбранного', async () => {
    renderCard(pollView({ multiple: true }));

    fireEvent.click(screen.getByRole('checkbox', { name: 'Первый' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Второй' }));
    expect(apiMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.vote }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ body: { optionIds: [OPTION_A, OPTION_B] } }),
    );
  });

  it('открытый опрос: кнопка голосующих на всю ширину и аватары вариантов', async () => {
    renderCard(
      pollView({
        resultsVisible: true,
        totalVoters: 2,
        myOptionIds: [OPTION_A],
        options: [
          { id: OPTION_A, text: 'Первый', votes: 2, mine: true },
          { id: OPTION_B, text: 'Второй', votes: 0, mine: false },
        ],
      }),
      {
        items: [
          {
            user: { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null },
            optionIds: [OPTION_A],
            votedAt: '2026-12-01T10:01:00.000Z',
          },
          {
            user: { id: 'u3', displayName: 'Вера Ночная', avatarUrl: null },
            optionIds: [OPTION_A],
            votedAt: '2026-12-01T10:02:00.000Z',
          },
        ],
        total: 2,
      },
    );

    const openVotes = screen.getByRole('button', { name: 'Посмотреть голоса (2)' });
    expect(openVotes.className).toContain('w-full');
    expect(screen.getByText('Проголосовали 2')).toBeTruthy();
    expect((await screen.findAllByTitle('Борис Ночной')).length).toBeGreaterThan(0);
    expect(screen.getAllByTitle('Вера Ночная').length).toBeGreaterThan(0);
  });

  it('анонимный опрос: кнопка голосов есть, имена не показываются', async () => {
    renderCard(pollView({ anonymous: true, resultsVisible: true, totalVoters: 5 }));

    const open = screen.getByRole('button', { name: 'Посмотреть голоса (5)' });
    expect(screen.queryByText('Проголосовали 5')).toBeNull();
    fireEvent.click(open);
    expect(await screen.findByText(ui.chat.poll.votersAnonymous)).toBeTruthy();
  });

  it('участник добавляет свой вариант — сразу в опрос', async () => {
    renderCard(pollView());

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOption }));
    const input = await screen.findByLabelText(ui.chat.poll.addOptionPlaceholder);
    fireEvent.change(input, { target: { value: 'Третий' } });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOptionSubmit }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/poll/options'),
        expect.objectContaining({ method: 'POST', body: { text: 'Третий' } }),
      ),
    );
  });

  it('свой вариант: Enter отправляет, «Отмена» закрывает окно', async () => {
    renderCard(pollView());

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOption }));
    const input = await screen.findByLabelText(ui.chat.poll.addOptionPlaceholder);
    fireEvent.change(input, { target: { value: 'Третий' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/poll/options'),
        expect.objectContaining({ method: 'POST', body: { text: 'Третий' } }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOption }));
    await screen.findByLabelText(ui.chat.poll.addOptionPlaceholder);
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.cancel }));

    await waitFor(() =>
      expect(screen.queryByLabelText(ui.chat.poll.addOptionPlaceholder)).toBeNull(),
    );
  });

  it('мультивыбор с переголосованием: варианты кликабельны, кнопка «Изменить голос»', async () => {
    renderCard(
      pollView({
        multiple: true,
        totalVoters: 1,
        totalVotes: 1,
        resultsVisible: true,
        myOptionIds: [OPTION_A],
        options: [
          { id: OPTION_A, text: 'Первый', votes: 1, mine: true },
          { id: OPTION_B, text: 'Второй', votes: 0, mine: false },
        ],
      }),
    );

    const change = screen.getByRole('button', { name: ui.chat.poll.changeVote });
    expect((change as HTMLButtonElement).disabled).toBe(true);
    const optionB = screen.getByRole('checkbox', { name: /Второй/ }) as HTMLButtonElement;
    expect(optionB.disabled).toBe(false);

    fireEvent.click(optionB);
    await waitFor(() => expect((change as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(change);
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining('/poll/vote'),
        expect.objectContaining({ body: { optionIds: [OPTION_A, OPTION_B] } }),
      ),
    );
  });

  it('canAddOption=false (лимит/read-only): строки «Добавить вариант» нет', () => {
    renderCard(pollView({ canAddOption: false }));
    expect(screen.queryByRole('button', { name: ui.chat.poll.addOption })).toBeNull();
  });

  it('глобальный модератор видит «Удалить опрос» даже без прав автора', async () => {
    useAuthStore.setState({
      user: { id: 'mod', permissions: [Permission.CHAT_MODERATE] } as never,
    });
    renderCard(pollView({ canVote: false, canClose: false, canEdit: false, canExport: false }));

    const trigger = screen.getByRole('button', { name: ui.chat.poll.menu });
    // Radix-меню открывается pointerdown (не click) — так же в jsdom.
    fireEvent.pointerDown(trigger, { button: 0 });

    expect(await screen.findByText(ui.chat.poll.deletePoll)).toBeTruthy();
  });

  it('просроченный опрос не зацикливает инвалидации ленты (#1121)', async () => {
    let client: QueryClient | null = null;
    renderCard(
      pollView({ closesAt: new Date(Date.now() - 60_000).toISOString() }),
      undefined,
      (value) => {
        client = value;
      },
    );
    const spy = vi.spyOn(client!, 'invalidateQueries');

    await new Promise((resolve) => setTimeout(resolve, 80));

    // Один цикл — лента + «кто голосовал»; повторные циклы означали бы
    // самоподдерживающийся эффект автозакрытия.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('свой вариант: дубль ловится локально, без запроса', async () => {
    renderCard(pollView());

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOption }));
    const input = await screen.findByLabelText(ui.chat.poll.addOptionPlaceholder);
    fireEvent.change(input, { target: { value: '  второй ' } });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOptionSubmit }));

    expect(await screen.findByText(ui.chat.poll.optionDuplicate)).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/poll/options'),
      expect.anything(),
    );
  });
});
