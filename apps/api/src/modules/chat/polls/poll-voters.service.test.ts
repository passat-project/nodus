import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { PollsService } from './polls.service.js';
import type { PollRow } from './poll.types.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const VIEWER = '55555555-5555-4555-8555-555555555555';
const NON_VOTER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OPTION_A = '66666666-6666-4666-8666-666666666666';
const OPTION_B = '77777777-7777-4777-8777-777777777777';

function row(overrides: Partial<PollRow> = {}): PollRow {
  return {
    id: POLL_ID,
    messageId: MESSAGE_ID,
    question: 'Куда поедем?',
    multiple: true,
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

describe('PollsService.voters (#1359)', () => {
  it('возвращает детерминированный порядок optionIds, свежий votedAt и список nonVoters', async () => {
    const polls = {
      snapshotForMessage: vi.fn(async () => ({
        row: row(),
        options: [
          { id: OPTION_A, pollId: POLL_ID, text: 'Первый', sortOrder: 0, createdById: null },
          { id: OPTION_B, pollId: POLL_ID, text: 'Второй', sortOrder: 1, createdById: null },
        ],
        votes: [
          {
            pollId: POLL_ID,
            optionId: OPTION_B,
            userId: VIEWER,
            createdAt: new Date('2026-12-01T10:05:00Z'),
          },
          {
            pollId: POLL_ID,
            optionId: OPTION_A,
            userId: VIEWER,
            createdAt: new Date('2026-12-01T10:01:00Z'),
          },
        ],
      })),
    };
    const messages = {
      findByIdInConversation: vi.fn(async () => ({ id: MESSAGE_ID, deletedAt: null })),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'owner' })),
      listMembers: vi.fn(async () => [
        { userId: AUTHOR, role: 'owner' },
        { userId: VIEWER, role: 'member' },
        { userId: NON_VOTER, role: 'member' },
      ]),
    };
    const userProfiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      findRefs: vi.fn(async () => [
        { id: AUTHOR, displayName: 'Анна Автор', avatarUrl: null },
        { id: VIEWER, displayName: 'Борис Участник', avatarUrl: null },
        { id: NON_VOTER, displayName: 'Вера Неголосовала', avatarUrl: null },
      ]),
    };
    const service = new PollsService(
      polls as never,
      messages as never,
      conversations as never,
      { run: vi.fn() } as never,
      { emit: vi.fn() } as never,
      { build: vi.fn() } as never,
      userProfiles as never,
    );

    const result = await service.voters(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    expect(result.total).toBe(1);
    expect(result.items[0]?.optionIds).toEqual([OPTION_A, OPTION_B]);
    expect(result.items[0]?.votedAt).toBe('2026-12-01T10:05:00.000Z');
    expect(result.nonVoters.map((u) => u.id)).toEqual([AUTHOR, NON_VOTER]);
  });

  it('анонимный опрос: 403 без чтения профилей', async () => {
    const findRefs = vi.fn();
    const service = new PollsService(
      {
        snapshotForMessage: vi.fn(async () => ({
          row: row({ anonymous: true }),
          options: [],
          votes: [],
        })),
      } as never,
      { findByIdInConversation: vi.fn(async () => ({ id: MESSAGE_ID, deletedAt: null })) } as never,
      { findMembership: vi.fn(async () => ({ role: 'owner' })) } as never,
      { run: vi.fn() } as never,
      { emit: vi.fn() } as never,
      { build: vi.fn() } as never,
      { findRefs } as never,
    );

    await expect(service.voters(AUTHOR, CONVERSATION_ID, MESSAGE_ID)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(findRefs).not.toHaveBeenCalled();
  });
});
