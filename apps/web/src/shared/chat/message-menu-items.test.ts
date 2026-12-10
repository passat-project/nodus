import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nodus/contracts';

import { buildMessageItems, buildSelectionItems } from './message-menu-items.js';

const message = {
  id: 'm1',
  seq: 1,
  threadRootId: null,
  text: 'Текст сообщения',
  readBy: [],
  deletedAt: null,
  attachments: [],
  forwardedFrom: null,
  kind: 'regular',
} as unknown as ChatMessage;

const actions = {
  reply: vi.fn(),
  quoteFragment: vi.fn(),
  copy: vi.fn(),
  edit: vi.fn(),
  forward: vi.fn(),
  toTask: vi.fn(),
  markResult: vi.fn(),
  pin: vi.fn(),
  copyLink: vi.fn(),
  favorite: vi.fn(),
  select: vi.fn(),
  delete: vi.fn(),
};

const input = (replyMode: 'quote' | 'thread') => ({
  message,
  mine: false,
  fragment: 'фрагмент',
  replyMode,
  isFavorite: false,
  canModerate: false,
  hideFavorite: false,
  taskId: undefined,
  actions,
});

describe('buildMessageItems: цитата в канале (#1027/#1139)', () => {
  it('в ленте канала пункт «Цитировать фрагмент» есть — цитата уходит в тред', () => {
    const ids = buildMessageItems(input('thread')).items.map((item) => item.id);
    expect(ids).toContain('quoteFragment');
  });

  it('в обычном чате/треде пункт цитаты остаётся', () => {
    const ids = buildMessageItems(input('quote')).items.map((item) => item.id);
    expect(ids).toContain('quoteFragment');
  });
});

describe('buildMessageItems: правка пересланного (#1072)', () => {
  const AUTHOR_ID = 'author-1';
  const OTHER_ID = 'author-2';

  const fwdMessage = (originalAuthorId: string) =>
    ({
      ...message,
      author: { id: AUTHOR_ID },
      forwardedFrom: {
        author: { id: originalAuthorId },
        conversationId: 'conv-src',
        messageId: 'src-1',
        threadRootId: null,
      },
    }) as unknown as ChatMessage;

  const idsOf = (msg: ChatMessage) =>
    buildMessageItems({ ...input('quote'), message: msg, mine: true }).items.map((i) => i.id);

  it('копия чужого текста — «Редактировать» нет (#111 сохранён)', () => {
    expect(idsOf(fwdMessage(OTHER_ID))).not.toContain('edit');
  });

  it('копия своего текста — «Редактировать» есть', () => {
    expect(idsOf(fwdMessage(AUTHOR_ID))).toContain('edit');
  });
});

/** Меню мультивыбора (#1121): опрос нельзя ни переслать, ни добавить в
 *  «Избранное» — это не запись, а живая карточка с голосами. */
function selectionItems(favoriteable: boolean, forwardable: boolean) {
  return buildSelectionItems({
    hideFavorite: false,
    favoriteable,
    forwardable,
    selectionPending: false,
    onFavoriteSelected: vi.fn(),
    onForwardSelected: vi.fn(),
    onDeleteSelected: vi.fn(),
    onCopySelected: vi.fn(),
    onClearSelection: vi.fn(),
  });
}

describe('меню выделения: опрос (#1121)', () => {
  it('опрос в выделении — нет «В избранное», «Переслать» недоступна', () => {
    const menu = selectionItems(false, false);
    const ids = menu.map((item) => item.id);
    expect(ids).not.toContain('favoriteSelected');
    expect(menu.find((item) => item.id === 'forwardSelected')?.disabled).toBe(true);
  });

  it('обычные сообщения — обе команды на месте', () => {
    const menu = selectionItems(true, true);
    const ids = menu.map((item) => item.id);
    expect(ids).toContain('favoriteSelected');
    expect(menu.find((item) => item.id === 'forwardSelected')?.disabled).toBe(false);
  });
});

describe('меню опроса по ПКМ: «Отменить голос» (#1359)', () => {
  it('показывает «Отменить голос», если пользователь голосовал и переголосование разрешено', () => {
    const withdrawPollVote = vi.fn();
    const pollMessage = {
      ...message,
      kind: 'poll',
      poll: {
        myOptionIds: ['opt-1'],
        canVote: true,
        closed: false,
        closesAt: null,
      },
    } as unknown as ChatMessage;
    const { items } = buildMessageItems({
      ...input('quote'),
      message: pollMessage,
      actions: { ...actions, withdrawPollVote },
    });
    const item = items.find((i) => i.id === 'withdrawPollVote');
    expect(item).toBeDefined();
    item?.run();
    expect(withdrawPollVote).toHaveBeenCalledTimes(1);
  });

  it('скрывает «Отменить голос» для закрытого опроса или без своего голоса', () => {
    const withdrawPollVote = vi.fn();
    const closedPoll = {
      ...message,
      kind: 'poll',
      poll: {
        myOptionIds: ['opt-1'],
        canVote: true,
        closed: true,
        closesAt: null,
      },
    } as unknown as ChatMessage;
    const unvotedPoll = {
      ...message,
      kind: 'poll',
      poll: {
        myOptionIds: [],
        canVote: true,
        closed: false,
        closesAt: null,
      },
    } as unknown as ChatMessage;
    expect(
      buildMessageItems({
        ...input('quote'),
        message: closedPoll,
        actions: { ...actions, withdrawPollVote },
      }).items.some((i) => i.id === 'withdrawPollVote'),
    ).toBe(false);
    const expiredPoll = {
      ...message,
      kind: 'poll',
      poll: {
        myOptionIds: ['opt-1'],
        canVote: true,
        closed: false,
        closesAt: '2026-12-10T00:00:00.000Z',
      },
    } as unknown as ChatMessage;
    expect(
      buildMessageItems({
        ...input('quote'),
        message: unvotedPoll,
        actions: { ...actions, withdrawPollVote },
      }).items.some((i) => i.id === 'withdrawPollVote'),
    ).toBe(false);
    expect(
      buildMessageItems({
        ...input('quote'),
        message: expiredPoll,
        now: Date.parse('2026-12-10T00:05:00.000Z'),
        actions: { ...actions, withdrawPollVote },
      }).items.some((i) => i.id === 'withdrawPollVote'),
    ).toBe(false);
  });
});
