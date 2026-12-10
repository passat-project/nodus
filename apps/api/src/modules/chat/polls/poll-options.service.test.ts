import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '@nodus/contracts';

import { PollOptionsService } from './poll-options.service.js';
import type { PollRow } from './poll.types.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const VIEWER = '55555555-5555-4555-8555-555555555555';

function pollRow(overrides: Partial<PollRow> = {}): PollRow {
  return {
    id: POLL_ID,
    messageId: MESSAGE_ID,
    question: 'Куда поедем?',
    multiple: false,
    anonymous: false,
    revote: true,
    allowAddOptions: true,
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
    options?: string[];
    userAdded?: number;
  } = {},
) {
  const tx = {};
  const poll = options.poll ?? pollRow();
  const texts = options.options ?? ['Да', 'Нет'];
  const polls = {
    lockForMessage: vi.fn(async () => poll),
    snapshotForMessage: vi.fn(async () => ({
      row: poll,
      options: texts.map((text, index) => ({
        id: `option-${index}`,
        pollId: POLL_ID,
        text,
        sortOrder: index,
        createdById: null,
      })),
      votes: [],
    })),
    countOptionsByAuthor: vi.fn(async () => options.userAdded ?? 0),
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
  return {
    instance: new PollOptionsService(
      polls as never,
      messages as never,
      conversations as never,
      txRunner as never,
      eventBus as never,
    ),
    polls,
    eventBus,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PollOptionsService.addOption (#1121)', () => {
  it('участник добавляет вариант — в конец, с автором и событием', async () => {
    const { instance, polls, eventBus } = setup();
    await instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: '  Может быть  ' });
    expect(polls.appendOption).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        pollId: POLL_ID,
        text: 'Может быть',
        sortOrder: 2,
        createdById: VIEWER,
      }),
    );
    expect(polls.updatePayload).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.poll_edited',
      expect.objectContaining({ pollId: POLL_ID }),
      expect.objectContaining({ actorId: VIEWER }),
    );
  });

  it('невидимые символы не обходят проверку дублей', async () => {
    const { instance, polls } = setup({ options: ['Да', 'Нет'] });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Да\u00AD' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTION_DUPLICATE });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('3 варианта от одного участника: CHAT_POLL_USER_OPTIONS_LIMIT', async () => {
    const { instance, polls } = setup({ userAdded: 3 });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Ещё один' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_USER_OPTIONS_LIMIT });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('12 вариантов всего: CHAT_POLL_OPTIONS_LIMIT', async () => {
    const { instance, polls } = setup({
      options: Array.from({ length: 12 }, (_, index) => `Вариант ${index + 1}`),
    });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Тринадцатый' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_OPTIONS_LIMIT });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('закрытый опрос: CHAT_POLL_CLOSED', async () => {
    const { instance } = setup({ poll: pollRow({ closedAt: new Date() }) });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_CLOSED });
  });

  it('не участник: 404 без оракула', async () => {
    const { instance } = setup({ role: null });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('allowAddOptions=false: CHAT_POLL_ADD_OPTION_DISABLED', async () => {
    const { instance, polls } = setup({ poll: pollRow({ allowAddOptions: false }) });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_ADD_OPTION_DISABLED });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });

  it('анонимный опрос: добавление вариантов запрещено (CHAT_POLL_ADD_OPTION_DISABLED)', async () => {
    const { instance, polls } = setup({
      poll: pollRow({ anonymous: true, allowAddOptions: true }),
    });
    await expect(
      instance.addOption(VIEWER, CONVERSATION_ID, MESSAGE_ID, { text: 'Может быть' }),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_POLL_ADD_OPTION_DISABLED });
    expect(polls.appendOption).not.toHaveBeenCalled();
  });
});
