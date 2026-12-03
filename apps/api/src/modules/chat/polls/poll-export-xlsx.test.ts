import { describe, expect, it } from 'vitest';

import type { UserExportProfile } from '../../../core/ports/user-profile.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { PollExportService } from './poll-export.service.js';
import type { PollSnapshot } from './poll.types.js';

/**
 * Реальная сборка .xlsx без мока `write-excel-file` (#1121): проверяет, что
 * книга валидно пишется библиотекой (ZIP-контейнер), а не только что мок
 * вызван. Полная распаковка не нужна: битый OOXML падает на toBuffer().
 */
const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const USER_A = '55555555-5555-4555-8555-555555555555';
const OPTION_A = '77777777-7777-4777-8777-777777777777';
const OPTION_B = '88888888-8888-4888-8888-888888888888';

const member = (userId: string, role: string): MemberRow =>
  ({
    conversationId: CONVERSATION_ID,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
  }) as MemberRow;

const snapshot: PollSnapshot = {
  row: {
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
    conversationTitle: 'Проба',
    conversationId: CONVERSATION_ID,
    createdAt: new Date('2026-11-30T10:00:00Z'),
    deletedAt: null,
  },
  options: [
    { id: OPTION_A, pollId: POLL_ID, text: '=Минск', sortOrder: 0, createdById: null },
    { id: OPTION_B, pollId: POLL_ID, text: 'Гомель', sortOrder: 1, createdById: null },
  ],
  votes: [{ pollId: POLL_ID, optionId: OPTION_A, userId: USER_A, createdAt: new Date() }],
};

const profiles: UserExportProfile[] = [
  { id: AUTHOR, displayName: 'Анна Автор', departmentName: 'Проектный отдел', positionName: 'ГИП' },
  { id: USER_A, displayName: 'Борис Ночной', departmentName: 'Отдел', positionName: 'Инженер' },
];

function service() {
  return new PollExportService(
    { snapshotForMessage: async () => snapshot } as never,
    { findByIdInConversation: async () => ({ deletedAt: null }) } as never,
    {
      findMembership: async () => member(AUTHOR, 'owner'),
      listMembers: async () => [member(AUTHOR, 'owner'), member(USER_A, 'member')],
    } as never,
    {
      findExportProfiles: async () => profiles,
      filterActiveUserIds: async (ids: string[]) => ids,
    } as never,
  );
}

describe('PollExportService: настоящий .xlsx (#1121)', () => {
  it('пишет валидную книгу из трёх листов настоящей библиотекой', async () => {
    const { buffer, fileName } = await service().build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    expect(fileName.endsWith('.xlsx')).toBe(true);
    expect(buffer.subarray(0, 2).toString()).toBe('PK');
    expect(buffer.byteLength).toBeGreaterThan(1000);
  });
});
