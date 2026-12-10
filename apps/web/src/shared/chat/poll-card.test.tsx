// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, PollView, PollVotersResult } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

const { apiMock, apiBlobMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  apiBlobMock: vi.fn(),
}));
vi.mock('../api-client.js', () => ({ api: apiMock, apiBlob: apiBlobMock }));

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
      { id: OPTION_A, text: 'Первый', votes: 0, mine: false, sampleVoters: [] },
      { id: OPTION_B, text: 'Второй', votes: 0, mine: false, sampleVoters: [] },
    ],
    multiple: false,
    anonymous: false,
    revote: true,
    allowAddOptions: true,
    closesAt: null,
    closedAt: null,
    closed: false,
    totalVoters: 0,
    totalVotes: 0,
    recentVoters: [],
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
  voters: PollVotersResult = { items: [], total: 0, nonVoters: [] },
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
  render(createElement(PollCard, { message: chat, mine: true }), { wrapper });
  return chat;
}

describe('опрос: карточка Telegram-раскладки (#1121, #1359)', () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiBlobMock.mockReset();
  });

  it('один выбор без переголосования: клик выбирает и меняет нижний слот на «Голосовать»', async () => {
    renderCard(pollView({ revote: false }));

    expect(screen.queryByRole('button', { name: ui.chat.poll.vote })).toBeNull();
    expect(screen.getByText(ui.chat.poll.noVotes)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Первый' }).getAttribute('aria-checked')).toBe('true');

    const voteButton = screen.getByRole('button', { name: ui.chat.poll.vote });
    fireEvent.click(voteButton);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ method: 'POST', body: { optionIds: [OPTION_A] } }),
    );
  });

  it('смена выбора до отправки заменяет вариант, повторный клик снимает отметку', () => {
    renderCard(pollView({ revote: false }));

    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Второй' }));

    expect(screen.getByRole('radio', { name: 'Первый' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(screen.getByRole('radio', { name: 'Второй' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('radio', { name: 'Второй' }));
    expect(screen.queryByRole('button', { name: ui.chat.poll.vote })).toBeNull();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('переголосование разрешено (один ответ): клик голосует сразу', async () => {
    renderCard(pollView());

    expect(screen.queryByRole('button', { name: ui.chat.poll.vote })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Первый' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ body: { optionIds: [OPTION_A] } }),
    );
  });

  it('несколько вариантов: единый нижний слот меняется на «Голосовать» без прыжка и шлёт набор', async () => {
    renderCard(pollView({ multiple: true, totalVoters: 2, resultsVisible: true }));

    expect(screen.getByRole('button', { name: '2 голоса ›' })).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Первый' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Второй' }));
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '2 голоса ›' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.vote }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith(
      expect.stringContaining('/poll/vote'),
      expect.objectContaining({ body: { optionIds: [OPTION_A, OPTION_B] } }),
    );
  });

  it('автор до своего голоса видит чистые чекбоксы без «0%» и может открыть итоги ссылкой снизу', () => {
    renderCard(
      pollView({
        multiple: true,
        resultsVisible: true,
        totalVoters: 1,
        recentVoters: [{ id: 'u2', displayName: 'Борис Ночной', avatarUrl: null }],
        options: [
          { id: OPTION_A, text: 'Первый', votes: 1, mine: false, sampleVoters: [] },
          { id: OPTION_B, text: 'Второй', votes: 0, mine: false, sampleVoters: [] },
        ],
      }),
    );

    expect(screen.queryByText('0%')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Первый' })).toBeTruthy();
    expect(screen.getByTitle('Борис Ночной')).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 голос ›' })).toBeTruthy();
    // Никаких N+1 запросов GET /poll/voters при рендере карточки.
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('после голоса: результаты только для чтения, аватары из батч-DTO, окно результатов с вкладками', async () => {
    const boris = { id: 'u2', displayName: 'Борис Ночной', avatarUrl: null };
    const vera = { id: 'u3', displayName: 'Вера Ночная', avatarUrl: null };
    const nonVoter = { id: 'u4', displayName: 'Глеб Ожидающий', avatarUrl: null };
    renderCard(
      pollView({
        multiple: true,
        resultsVisible: true,
        totalVoters: 2,
        membersCount: 3,
        canExport: true,
        myOptionIds: [OPTION_A],
        recentVoters: [boris, vera],
        options: [
          { id: OPTION_A, text: 'Первый', votes: 2, mine: true, sampleVoters: [boris, vera] },
          { id: OPTION_B, text: 'Второй', votes: 0, mine: false, sampleVoters: [] },
        ],
      }),
      {
        items: [
          { user: boris, optionIds: [OPTION_A], votedAt: '2026-12-01T10:01:00.000Z' },
          { user: vera, optionIds: [OPTION_A], votedAt: '2026-12-01T10:02:00.000Z' },
        ],
        total: 2,
        nonVoters: [nonVoter],
      },
    );

    // После голоса варианты не кликабельны и кнопки «Изменить голос» нет.
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: ui.chat.poll.changeVote })).toBeNull();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(screen.getByText('0%')).toBeTruthy();
    expect(screen.getAllByTitle('Борис Ночной').length).toBeGreaterThan(0);
    // До открытия диалога запрос GET /poll/voters не уходит.
    expect(apiMock).not.toHaveBeenCalled();

    const openVotes = screen.getByRole('button', { name: 'Посмотреть голоса (2)' });
    fireEvent.click(openVotes);

    expect(await screen.findByRole('tab', { name: ui.chat.poll.resultsTabByOption })).toBeTruthy();
    expect(await screen.findByText('Борис Ночной')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: ui.chat.poll.resultsTabNonVoters(1) }));
    expect(await screen.findByText('Глеб Ожидающий')).toBeTruthy();

    expect(screen.getByRole('button', { name: ui.chat.poll.export })).toBeTruthy();
  });

  it('анонимный опрос: имена скрыты, внизу некликабельный счётчик', () => {
    renderCard(
      pollView({
        anonymous: true,
        resultsVisible: true,
        totalVoters: 5,
        myOptionIds: [OPTION_A],
        options: [
          { id: OPTION_A, text: 'Первый', votes: 5, mine: true, sampleVoters: [] },
          { id: OPTION_B, text: 'Второй', votes: 0, mine: false, sampleVoters: [] },
        ],
      }),
    );

    expect(screen.getByText(ui.chat.poll.anonymousNote)).toBeTruthy();
    expect(screen.getByText('5 голосов')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /голос/i })).toBeNull();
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

  it('canAddOption=false: строки «Добавить вариант» нет', () => {
    renderCard(pollView({ canAddOption: false }));
    expect(screen.queryByRole('button', { name: ui.chat.poll.addOption })).toBeNull();
  });

  it('глобальный модератор видит «Удалить опрос» даже без прав автора', async () => {
    useAuthStore.setState({
      user: { id: 'mod', permissions: [Permission.CHAT_MODERATE] } as never,
    });
    renderCard(pollView({ canVote: false, canClose: false, canEdit: false, canExport: false }));

    const trigger = screen.getByRole('button', { name: ui.chat.poll.menu });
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
