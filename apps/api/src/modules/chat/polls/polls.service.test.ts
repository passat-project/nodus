import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { PollsService } from './polls.service.js';
import type { PollRow } from './poll.types.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const VIEWER = '55555555-5555-4555-8555-555555555555';
const OPTION_A = '66666666-6666-4666-8666-666666666666';
const OPTION_B = '77777777-7777-4777-8777-777777777777';

function pollRow(overrides: Partial<PollRow> = {}): PollRow {
  return {
    id: POLL_ID,
    messageId: MESSAGE_ID,
    question: 'Куда поедем?',
    multiple: false,
    anonymous: false,
    revote: true,
    closesAt: null,
    closedAt: null,
    createdBy: AUTHOR,
    authorId: AUTHOR,
    conversationType: 'group',
    conversationTitle: null,
    conversationId: CONVERSATION_ID,
    createdAt: new Date(),
    ...overrides,
  };
}

function setup(
  options: {
    role?: string | null;
    poll?: PollRow;
    existingVotes?: string[];
    countVotes?: number;
    snapshotOptions?: string[];
  } = {},
) {
  const tx = {};
  const polls = {
    lockForMessage: vi.fn(async () => options.poll ?? pollRow()),
    optionIds: vi.fn(async () => new Set([OPTION_A, OPTION_B])),
    votesOfUser: vi.fn(async () => (options.existingVotes ?? []).map((optionId) => ({ optionId }))),
    replaceVotes: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    countVotes: vi.fn(async () => options.countVotes ?? 0),
    edit: vi.fn(async () => undefined),
    updateMessageSnapshot: vi.fn(async () => undefined),
    voters: vi.fn(async () => []),
    snapshotForMessage: vi.fn(async () =>
      options.snapshotOptions
        ? {
            row: options.poll ?? pollRow(),
            options: options.snapshotOptions.map((text, index) => ({
              id: `option-${index}`,
              pollId: POLL_ID,
              text,
              sortOrder: index,
            })),
            votes: [],
          }
        : null,
    ),
    appendOption: vi.fn(async () => undefined),
    updatePayload: vi.fn(async () => undefined),
  };
  const messages = {
    findByIdInConversation: vi.fn(async () => ({ id: MESSAGE_ID, deletedAt: null })),
  };
  const conversations = {
    findMembership: vi.fn(async () =>
      options.role === null ? null : { role: options.role ?? 'member' },
    ),
    listMembers: vi.fn(async () => []),
  };
  const txRunner = { run: vi.fn(async (fn: (txArg: unknown) => unknown) => fn(tx)) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const exporter = {
    build: vi.fn(async () => ({ buffer: Buffer.from('PK'), fileName: 'x.xlsx' })),
  };
  const userProfiles = {
    findRefs: vi.fn(async () => []),
    findExportProfiles: vi.fn(async () => []),
  };
  return {
    instance: new PollsService(
      polls as never,
      messages as never,
      conversations as never,
      txRunner as never,
      eventBus as never,
      exporter as never,
      userProfiles as never,
    ),
    polls,
    eventBus,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PollsService.vote (#1121)', () => {
  it('валидный голос: заменяет выбор и эмитит событие', async () => {
    const { instance, polls, eventBus } = setup();
    await instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, { optionIds: [OPTION_A] });
    expect(polls.replaceVotes).toHaveBeenCalledWith(POLL_ID, VIEWER, [OPTION_A], expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_vote',
      expect.objectContaining({ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID }),
      expect.anything(),
    );
  });

  it('закрытый опрос: CHAT_POLL_CLOSED, без записи', async () => {
    const { instance, polls } = setup({ poll: pollRow({ closedAt: new Date() }) });
    await expect(
      instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, { optionIds: [OPTION_A] }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_CLOSED });
    expect(polls.replaceVotes).not.toHaveBeenCalled();
  });

  it('чужой вариант: CHAT_POLL_OPTION_INVALID', async () => {
    const { instance } = setup();
    await expect(
      instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, {
        optionIds: ['99999999-9999-4999-8999-999999999999'],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTION_INVALID });
  });

  it('одиночный выбор: ровно один вариант', async () => {
    const { instance } = setup();
    await expect(
      instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, {
        optionIds: [OPTION_A, OPTION_B],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTION_INVALID });
  });

  it('переголосование запрещено: CHAT_POLL_REVOTE_DISABLED', async () => {
    const { instance } = setup({
      poll: pollRow({ revote: false }),
      existingVotes: [OPTION_A],
    });
    await expect(
      instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, { optionIds: [OPTION_B] }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_REVOTE_DISABLED });
  });

  it('не член: 404', async () => {
    const { instance } = setup({ role: null });
    await expect(
      instance.vote(VIEWER, CONVERSATION_ID, MESSAGE_ID, { optionIds: [OPTION_A] }),
    ).rejects.toBeInstanceOf(DomainException);
  });
});

describe('PollsService.withdrawVote (#1121)', () => {
  it('отмена голоса: удаляет выборы и эмитит событие', async () => {
    const { instance, polls, eventBus } = setup({ existingVotes: [OPTION_A] });
    await instance.withdrawVote(VIEWER, CONVERSATION_ID, MESSAGE_ID);
    expect(polls.replaceVotes).toHaveBeenCalledWith(POLL_ID, VIEWER, [], expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_vote',
      expect.objectContaining({ pollId: POLL_ID }),
      expect.anything(),
    );
  });

  it('нет голоса: идемпотентный no-op без события', async () => {
    const { instance, polls, eventBus } = setup();
    await instance.withdrawVote(VIEWER, CONVERSATION_ID, MESSAGE_ID);
    expect(polls.replaceVotes).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('переголосование запрещено: CHAT_POLL_REVOTE_DISABLED', async () => {
    const { instance } = setup({
      poll: pollRow({ revote: false }),
      existingVotes: [OPTION_A],
    });
    await expect(instance.withdrawVote(VIEWER, CONVERSATION_ID, MESSAGE_ID)).rejects.toMatchObject({
      code: ErrorCode.CHAT_POLL_REVOTE_DISABLED,
    });
  });

  it('закрытый опрос: CHAT_POLL_CLOSED', async () => {
    const { instance } = setup({ poll: pollRow({ closedAt: new Date() }) });
    await expect(instance.withdrawVote(VIEWER, CONVERSATION_ID, MESSAGE_ID)).rejects.toMatchObject({
      code: ErrorCode.CHAT_POLL_CLOSED,
    });
  });
});

describe('PollsService.close (#1121)', () => {
  it('чужой участник закрыть не может', async () => {
    const { instance, polls } = setup({ role: 'member' });
    await expect(instance.close(VIEWER, CONVERSATION_ID, MESSAGE_ID)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(polls.close).not.toHaveBeenCalled();
  });

  it('админ чата закрывает и эмитит событие', async () => {
    const { instance, polls, eventBus } = setup({ role: 'admin' });
    await instance.close(VIEWER, CONVERSATION_ID, MESSAGE_ID);
    expect(polls.close).toHaveBeenCalledWith(POLL_ID, expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_closed',
      expect.objectContaining({ pollId: POLL_ID }),
      expect.anything(),
    );
  });

  it('повторное закрытие идемпотентно и не эмитит', async () => {
    const { instance, polls, eventBus } = setup({
      poll: pollRow({ closedAt: new Date() }),
    });
    await instance.close(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    expect(polls.close).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});

describe('PollsService.edit (#1121)', () => {
  it('автор правит до первого голоса', async () => {
    const { instance, polls, eventBus } = setup({ role: 'owner' });
    await instance.edit(AUTHOR, CONVERSATION_ID, MESSAGE_ID, {
      question: 'Новый вопрос',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: false,
      revote: true,
    });
    expect(polls.edit).toHaveBeenCalled();
    expect(polls.updateMessageSnapshot).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_edited',
      expect.objectContaining({ pollId: POLL_ID }),
      expect.anything(),
    );
  });

  it('после первого голоса правка запрещена', async () => {
    const { instance, polls } = setup({ role: 'owner', countVotes: 1 });
    await expect(
      instance.edit(AUTHOR, CONVERSATION_ID, MESSAGE_ID, {
        question: 'Новый',
        options: ['Да', 'Нет'],
        multiple: false,
        anonymous: false,
        revote: true,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_EDIT_LOCKED });
    expect(polls.edit).not.toHaveBeenCalled();
  });

  it('не автор править не может', async () => {
    const { instance } = setup({ role: 'admin' });
    await expect(
      instance.edit(VIEWER, CONVERSATION_ID, MESSAGE_ID, {
        question: 'Новый',
        options: ['Да', 'Нет'],
        multiple: false,
        anonymous: false,
        revote: true,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});

describe('PollsService.addOption (#1121)', () => {
  it('участник добавляет вариант — сразу в конец и с событием', async () => {
    const { instance, polls, eventBus } = setup({ snapshotOptions: ['Да', 'Нет'] });
    await instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: '  Может быть  ' });
    expect(polls.appendOption).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pollId: POLL_ID, text: 'Может быть', sortOrder: 2 }),
    );
    expect(polls.updatePayload).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_edited',
      expect.objectContaining({ pollId: POLL_ID }),
      expect.anything(),
    );
  });

  it('дубль без учёта регистра: CHAT_POLL_OPTION_DUPLICATE', async () => {
    const { instance, polls } = setup({ snapshotOptions: ['Да', 'Нет'] });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'да' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTION_DUPLICATE });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('12 вариантов: CHAT_POLL_OPTIONS_LIMIT', async () => {
    const { instance, polls } = setup({
      snapshotOptions: Array.from({ length: 12 }, (_, index) => `Вариант ${index + 1}`),
    });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Тринадцатый' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTIONS_LIMIT });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('закрытый опрос: CHAT_POLL_CLOSED', async () => {
    const { instance } = setup({
      poll: pollRow({ closedAt: new Date() }),
      snapshotOptions: ['Да', 'Нет'],
    });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_CLOSED });
  });

  it('не участник: 404 без оракула', async () => {
    const { instance } = setup({ role: null, snapshotOptions: ['Да', 'Нет'] });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
