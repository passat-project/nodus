import { describe, expect, it } from 'vitest';

import type { MemberRow } from '../conversations/conversations.repository.js';
import { buildPollView, collectPollVoterIds } from './poll-dto.js';
import type { PollSnapshot } from './poll.types.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const AUTHOR = '33333333-3333-4333-8333-333333333333';
const USER_A = '44444444-4444-4444-8444-444444444444';
const USER_B = '55555555-5555-4555-8555-555555555555';
const USER_C = '99999999-9999-4999-8999-999999999999';
const OPTION_A = '66666666-6666-4666-8666-666666666666';
const OPTION_B = '77777777-7777-4777-8777-777777777777';
const CONVERSATION_ID = '88888888-8888-4888-8888-888888888888';

function member(userId: string, role: string): MemberRow {
  return {
    conversationId: CONVERSATION_ID,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
  } as MemberRow;
}

function snapshot(overrides: Partial<PollSnapshot['row']> = {}): PollSnapshot {
  return {
    row: {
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
      conversationTitle: 'Проба',
      conversationId: CONVERSATION_ID,
      createdAt: new Date('2026-11-30T10:00:00Z'),
      ...overrides,
    },
    options: [
      { id: OPTION_A, pollId: POLL_ID, text: 'Минск', sortOrder: 0, createdById: null },
      { id: OPTION_B, pollId: POLL_ID, text: 'Гомель', sortOrder: 1, createdById: null },
    ],
    votes: [
      { pollId: POLL_ID, optionId: OPTION_A, userId: USER_A, createdAt: new Date() },
      { pollId: POLL_ID, optionId: OPTION_B, userId: USER_B, createdAt: new Date() },
    ],
  };
}

describe('buildPollView (#1121)', () => {
  const members = [member(AUTHOR, 'owner'), member(USER_A, 'member'), member(USER_B, 'member')];

  it('считает голоса и права автора', () => {
    const view = buildPollView(snapshot(), AUTHOR, members);
    expect(view.totalVoters).toBe(2);
    expect(view.totalVotes).toBe(2);
    expect(view.membersCount).toBe(3);
    expect(view.options.map((option) => option.votes)).toEqual([1, 1]);
    expect(view.myOptionIds).toEqual([]);
    expect(view.canVote).toBe(true);
    expect(view.canClose).toBe(true);
    expect(view.canExport).toBe(true);
    expect(view.canAddOption).toBe(true);
    // Голоса уже есть — правка вопроса закрыта.
    expect(view.canEdit).toBe(false);
  });

  it('не голосовавший член видит только число, без распределения', () => {
    const view = buildPollView(snapshot(), USER_C, [...members, member(USER_C, 'member')]);
    expect(view.resultsVisible).toBe(false);
    expect(view.totalVoters).toBe(2);
    expect(view.totalVotes).toBe(0);
    expect(view.options.every((option) => option.votes === 0)).toBe(true);
    expect(view.canVote).toBe(true);
  });

  it('«мой голос» и запрет переголосования', () => {
    const view = buildPollView(snapshot({ revote: false }), USER_A, members);
    expect(view.myOptionIds).toEqual([OPTION_A]);
    expect(view.options.find((option) => option.id === OPTION_A)?.mine).toBe(true);
    expect(view.canVote).toBe(false);
    expect(view.canClose).toBe(false);
    expect(view.canExport).toBe(false);
    // Свой вариант в открытом опросе доступен и проголосовавшему.
    expect(view.canAddOption).toBe(true);
  });

  it('закрытый опрос: голосовать нельзя, результаты видны', () => {
    const view = buildPollView(snapshot({ closedAt: new Date() }), USER_A, members);
    expect(view.closed).toBe(true);
    expect(view.canVote).toBe(false);
  });

  it('автозакрытие по closesAt', () => {
    const view = buildPollView(
      snapshot({ closesAt: new Date(Date.now() - 1000) }),
      AUTHOR,
      members,
    );
    expect(view.closed).toBe(true);
    expect(view.canVote).toBe(false);
  });

  it('в личной переписке закрывает только автор', () => {
    const direct = snapshot({ conversationType: 'direct' });
    const authorView = buildPollView(direct, AUTHOR, [
      member(AUTHOR, 'owner'),
      member(USER_A, 'member'),
    ]);
    const peerView = buildPollView(direct, USER_A, [
      member(AUTHOR, 'owner'),
      member(USER_A, 'member'),
    ]);
    expect(authorView.canClose).toBe(true);
    expect(authorView.canExport).toBe(true);
    expect(peerView.canClose).toBe(false);
    expect(peerView.canExport).toBe(false);
  });

  it('админ чата видит результаты и может закрыть чужой опрос', () => {
    const view = buildPollView(snapshot(), USER_A, [
      member(AUTHOR, 'owner'),
      member(USER_A, 'admin'),
      member(USER_B, 'member'),
    ]);
    expect(view.canClose).toBe(true);
    expect(view.canExport).toBe(true);
    expect(view.canEdit).toBe(false);
  });

  it('несколько ответов: сумма голосов больше числа проголосовавших', () => {
    const multi: PollSnapshot = {
      ...snapshot({ multiple: true }),
      votes: [
        { pollId: POLL_ID, optionId: OPTION_A, userId: USER_A, createdAt: new Date() },
        { pollId: POLL_ID, optionId: OPTION_B, userId: USER_A, createdAt: new Date() },
      ],
    };
    const view = buildPollView(multi, USER_A, members);
    expect(view.totalVoters).toBe(1);
    expect(view.totalVotes).toBe(2);
    expect(view.myOptionIds).toEqual([OPTION_A, OPTION_B]);
  });

  it('allowAddOptions=false и анонимный опрос: canAddOption=false', () => {
    expect(buildPollView(snapshot({ allowAddOptions: false }), USER_A, members).canAddOption).toBe(
      false,
    );
    expect(
      buildPollView(snapshot({ anonymous: true, allowAddOptions: true }), USER_A, members)
        .canAddOption,
    ).toBe(false);
  });

  it('recentVoters и sampleVoters батчатся из refs и не утекают в анонимном опросе', () => {
    const refs = new Map([
      [USER_A, { id: USER_A, displayName: 'Анна', avatarUrl: null }],
      [USER_B, { id: USER_B, displayName: 'Борис', avatarUrl: null }],
    ]);
    const snap = snapshot();
    expect(collectPollVoterIds(new Map([[MESSAGE_ID, snap]]))).toEqual(new Set([USER_A, USER_B]));

    // Не голосовавший в открытом опросе видит recentVoters в шапке, но НЕ sampleVoters вариантов.
    const unvoted = buildPollView(snap, USER_C, [...members, member(USER_C, 'member')], refs);
    expect(unvoted.recentVoters.map((u) => u.id)).toEqual([USER_A, USER_B]);
    expect(unvoted.options.every((o) => o.sampleVoters.length === 0)).toBe(true);

    // Проголосовавший видит и recentVoters, и sampleVoters на вариантах.
    const voted = buildPollView(snap, USER_A, members, refs);
    expect(voted.options[0]?.sampleVoters.map((u) => u.id)).toEqual([USER_A]);
    expect(voted.options[1]?.sampleVoters.map((u) => u.id)).toEqual([USER_B]);

    // Анонимный опрос: ни collectPollVoterIds, ни recentVoters, ни sampleVoters не раскрываются.
    const anonSnap = snapshot({ anonymous: true });
    expect(collectPollVoterIds(new Map([[MESSAGE_ID, anonSnap]])).size).toBe(0);
    const anonView = buildPollView(anonSnap, AUTHOR, members, refs);
    expect(anonView.recentVoters).toEqual([]);
    expect(anonView.options.every((o) => o.sampleVoters.length === 0)).toBe(true);
  });
});
