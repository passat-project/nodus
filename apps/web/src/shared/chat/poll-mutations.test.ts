import type { ChatMessage, PollView } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { predictPollVote, predictPollWithdraw } from './poll-mutations.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const OPTION_A = '22222222-2222-4222-8222-222222222222';
const OPTION_B = '33333333-3333-4333-8333-333333333333';

function poll(overrides: Partial<PollView> = {}): PollView {
  return {
    pollId: POLL_ID,
    question: 'Куда поедем?',
    options: [
      { id: OPTION_A, text: 'Минск', votes: 0, mine: false, sampleVoters: [] },
      { id: OPTION_B, text: 'Гомель', votes: 0, mine: false, sampleVoters: [] },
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
    membersCount: 3,
    myOptionIds: [],
    canVote: true,
    canClose: false,
    canEdit: false,
    canExport: false,
    canAddOption: true,
    ...overrides,
  };
}

function message(value: PollView): ChatMessage {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    conversationId: '55555555-5555-4555-8555-555555555555',
    seq: 1,
    clientMessageId: 'client',
    author: { id: '66666666-6666-4666-8666-666666666666', displayName: 'Анна', avatarUrl: null },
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
    createdAt: new Date().toISOString(),
  };
}

describe('predictPollVote (#1121)', () => {
  it('первый голос: +1 вариант и +1 проголосовавший', () => {
    const next = predictPollVote(message(poll()), [OPTION_A]);
    expect(next.poll?.options[0]?.votes).toBe(1);
    expect(next.poll?.options[0]?.mine).toBe(true);
    expect(next.poll?.totalVoters).toBe(1);
    expect(next.poll?.totalVotes).toBe(1);
    expect(next.poll?.myOptionIds).toEqual([OPTION_A]);
    expect(next.poll?.resultsVisible).toBe(true);
    expect(next.poll?.canEdit).toBe(false);
  });

  it('переголосование: старый вариант −1, новый +1, число людей не растёт', () => {
    const voted = poll({
      totalVoters: 1,
      totalVotes: 1,
      myOptionIds: [OPTION_A],
      options: [
        { id: OPTION_A, text: 'Минск', votes: 1, mine: true, sampleVoters: [] },
        { id: OPTION_B, text: 'Гомель', votes: 0, mine: false, sampleVoters: [] },
      ],
    });
    const next = predictPollVote(message(voted), [OPTION_B]);
    expect(next.poll?.options[0]?.votes).toBe(0);
    expect(next.poll?.options[1]?.votes).toBe(1);
    expect(next.poll?.totalVoters).toBe(1);
    expect(next.poll?.totalVotes).toBe(1);
    expect(next.poll?.myOptionIds).toEqual([OPTION_B]);
  });

  it('несколько ответов: сумма голосов больше людей', () => {
    const multi = poll({ multiple: true });
    const next = predictPollVote(message(multi), [OPTION_A, OPTION_B]);
    expect(next.poll?.totalVoters).toBe(1);
    expect(next.poll?.totalVotes).toBe(2);
    expect(next.poll?.options.every((option) => option.mine)).toBe(true);
  });

  it('запрет переголосования: canVote гаснет', () => {
    const noRevote = poll({ revote: false, myOptionIds: [OPTION_A], totalVoters: 1 });
    const next = predictPollVote(message(noRevote), [OPTION_B]);
    expect(next.poll?.canVote).toBe(false);
  });

  it('отмена голоса: убирает выбор, счётчики и распределение', () => {
    const voted = poll({
      totalVoters: 1,
      totalVotes: 1,
      myOptionIds: [OPTION_A],
      resultsVisible: true,
      options: [
        { id: OPTION_A, text: 'Минск', votes: 1, mine: true, sampleVoters: [] },
        { id: OPTION_B, text: 'Гомель', votes: 0, mine: false, sampleVoters: [] },
      ],
    });
    const next = predictPollWithdraw(message(voted));
    expect(next.poll?.myOptionIds).toEqual([]);
    expect(next.poll?.totalVoters).toBe(0);
    expect(next.poll?.totalVotes).toBe(0);
    expect(next.poll?.options.every((option) => option.votes === 0)).toBe(true);
    expect(next.poll?.resultsVisible).toBe(false);
    expect(next.poll?.canVote).toBe(true);
  });
});
