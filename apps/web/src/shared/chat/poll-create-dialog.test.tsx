// @vitest-environment jsdom
import type { PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn<(vars: unknown) => Promise<unknown>>(),
  edit: vi.fn<(vars: unknown) => Promise<unknown>>(),
  close: vi.fn(),
  state: {
    request: null as null | {
      conversationId: string;
      edit?: { messageId: string; poll: PollView };
    },
  },
  conversationType: 'group' as 'group' | 'direct',
}));

vi.mock('./send-message.js', () => ({
  useSendChatMessage: () => ({ mutateAsync: mocks.send }),
}));
vi.mock('./poll-mutations.js', () => ({
  usePollEdit: () => ({ mutateAsync: mocks.edit }),
  pollErrorText: (_err: unknown, fallback: string) => fallback,
}));
vi.mock('./dialog-stores.js', () => ({
  usePollDialog: (selector: (state: { request: unknown; close: () => void }) => unknown) =>
    selector({ request: mocks.state.request, close: mocks.close }),
}));
vi.mock('./chat-queries.js', () => ({
  cachedConversation: () => ({ type: mocks.conversationType }),
}));

import { PollCreateDialogHost } from './poll-create-dialog.js';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  mocks.send.mockResolvedValue({});
  mocks.edit.mockResolvedValue({});
  mocks.conversationType = 'group';
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const OPTION_A = '11111111-1111-4111-8111-111111111111';
const OPTION_B = '22222222-2222-4222-8222-222222222222';

function pollView(overrides: Partial<PollView> = {}): PollView {
  return {
    pollId: '33333333-3333-4333-8333-333333333333',
    question: 'Где обедаем?',
    options: [
      { id: OPTION_A, text: 'Столовая', votes: 0, mine: false, sampleVoters: [] },
      { id: OPTION_B, text: 'Кафе', votes: 0, mine: false, sampleVoters: [] },
    ],
    multiple: false,
    anonymous: false,
    revote: true,
    allowAddOptions: false,
    closesAt: null,
    closedAt: null,
    closed: false,
    totalVoters: 0,
    totalVotes: 0,
    recentVoters: [],
    resultsVisible: false,
    membersCount: 5,
    myOptionIds: [],
    canVote: true,
    canClose: false,
    canEdit: true,
    canExport: false,
    canAddOption: false,
    ...overrides,
  };
}

function setup(request: { conversationId: string; edit?: { messageId: string; poll: PollView } }) {
  mocks.state.request = request;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <PollCreateDialogHost />
    </QueryClientProvider>,
  );
}

function optionInput(index: number): HTMLElement {
  return screen.getByLabelText(`${ui.chat.poll.optionPlaceholder} ${index + 1}`);
}

function fillBase(question = 'Где обедаем?', first = 'Столовая', second = 'Кафе'): void {
  fireEvent.change(screen.getByPlaceholderText(ui.chat.poll.questionPlaceholder), {
    target: { value: question },
  });
  fireEvent.change(optionInput(0), { target: { value: first } });
  fireEvent.change(optionInput(1), { target: { value: second } });
}

describe('окно создания опроса (#1121, #1359)', () => {
  it('создаёт опрос: вопрос, варианты и настройки уходят отправкой сообщения', async () => {
    setup({ conversationId: 'c1' });
    fillBase();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send).toHaveBeenCalledWith({
      text: 'Где обедаем?',
      poll: {
        question: 'Где обедаем?',
        options: ['Столовая', 'Кафе'],
        multiple: false,
        anonymous: false,
        revote: true,
        allowAddOptions: false,
        closesAt: null,
      },
    });
    await waitFor(() => expect(mocks.close).toHaveBeenCalled());
  });

  it('валидация: пустой вопрос, пустые варианты, повтор и прошедший срок', async () => {
    setup({ conversationId: 'c1' });

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));
    expect(await screen.findByText(ui.chat.poll.questionRequired)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(ui.chat.poll.questionPlaceholder), {
      target: { value: 'Вопрос' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));
    expect(await screen.findByText(ui.chat.poll.optionsRequired)).toBeTruthy();

    fireEvent.change(optionInput(0), { target: { value: 'Столовая' } });
    fireEvent.change(optionInput(1), { target: { value: 'столовая' } });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));
    expect(await screen.findByText(ui.chat.poll.optionDuplicate)).toBeTruthy();

    fireEvent.change(optionInput(1), { target: { value: 'Кафе' } });
    fireEvent.click(screen.getByRole('switch', { name: new RegExp(ui.chat.poll.closeAt) }));
    const dateInput = screen.getByLabelText(ui.chat.poll.closeAt) as HTMLInputElement;
    expect(dateInput.value).not.toBe('');
    fireEvent.change(dateInput, { target: { value: '2020-01-01T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));
    expect(await screen.findByText(ui.chat.poll.deadlinePast)).toBeTruthy();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('варианты добавляются, переставляются и удаляются, курсор встаёт в новый вариант', async () => {
    setup({ conversationId: 'c1' });
    fillBase();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.addOption }));
    const third = optionInput(2);
    expect(document.activeElement).toBe(third);

    fireEvent.change(third, { target: { value: 'Пиццерия' } });
    const moveUp = screen.getAllByRole('button', { name: ui.chat.poll.moveOptionUp });
    fireEvent.click(moveUp[2]!);
    expect((optionInput(1) as HTMLInputElement).value).toBe('Пиццерия');

    const removeButtons = screen.getAllByRole('button', { name: ui.chat.poll.removeOption });
    fireEvent.click(removeButtons[1]!);

    expect(screen.queryByLabelText(`${ui.chat.poll.optionPlaceholder} 3`)).toBeNull();
  });

  it('включение анонимности отключает «Разрешить добавлять варианты»', async () => {
    setup({ conversationId: 'c1' });
    fillBase();

    const addSwitch = screen.getByRole('switch', {
      name: new RegExp(ui.chat.poll.allowAddOptions),
    });
    const anonSwitch = screen.getByRole('switch', { name: new RegExp(ui.chat.poll.anonymous) });

    fireEvent.click(addSwitch);
    expect(addSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(anonSwitch);
    expect(addSwitch.getAttribute('aria-checked')).toBe('false');
    expect((addSwitch as HTMLButtonElement).disabled).toBe(true);
  });

  it('быстрый пресет срока автозакрытия подставляет будущую дату', async () => {
    setup({ conversationId: 'c1' });
    fillBase();

    fireEvent.click(screen.getByRole('switch', { name: new RegExp(ui.chat.poll.closeAt) }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.deadlinePreset1h }));
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    const sent = mocks.send.mock.calls[0]?.[0] as { poll: { closesAt: string | null } };
    expect(sent.poll.closesAt).toBeTruthy();
    expect(new Date(sent.poll.closesAt!).getTime()).toBeGreaterThan(Date.now());
  });

  it('кнопка «Отмена» закрывает окно без отправки', () => {
    setup({ conversationId: 'c1' });

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.cancel }));

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('личная переписка: анонимность выключена и объяснена', async () => {
    mocks.conversationType = 'direct';
    setup({ conversationId: 'direct-1' });
    expect(screen.getByText(ui.chat.poll.anonymousDirectHint)).toBeTruthy();
    expect(screen.queryByRole('switch', { name: new RegExp(ui.chat.poll.anonymous) })).toBeNull();

    fillBase();
    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      poll: { anonymous: false },
    });
  });

  it('правка: поля заполнены, срок показан в локальном времени, уходит отдельный запрос', async () => {
    const closesAtDate = new Date(Date.now() + 3_600_000);
    closesAtDate.setSeconds(0, 0);
    const closesAt = closesAtDate.toISOString();
    const edit = {
      messageId: '44444444-4444-4444-8444-444444444444',
      poll: pollView({ closesAt, multiple: true, anonymous: true }),
    };
    setup({ conversationId: 'c1', edit });

    expect(screen.getByText(ui.chat.poll.editTitle)).toBeTruthy();
    expect(
      (screen.getByPlaceholderText(ui.chat.poll.questionPlaceholder) as HTMLTextAreaElement).value,
    ).toBe('Где обедаем?');

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.save }));

    await waitFor(() => expect(mocks.edit).toHaveBeenCalledTimes(1));
    expect(mocks.edit).toHaveBeenCalledWith({
      messageId: edit.messageId,
      body: {
        question: 'Где обедаем?',
        options: ['Столовая', 'Кафе'],
        multiple: true,
        anonymous: true,
        revote: true,
        allowAddOptions: false,
        closesAt,
      },
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('ошибка отправки: окно не закрывается, причина — одним тостом пути отправки', async () => {
    mocks.send.mockRejectedValueOnce(new Error('network'));
    setup({ conversationId: 'c1' });
    fillBase();

    fireEvent.click(screen.getByRole('button', { name: ui.chat.poll.send }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.close).not.toHaveBeenCalled();
    expect(screen.queryByText(ui.chat.poll.createError)).toBeNull();
  });
});
