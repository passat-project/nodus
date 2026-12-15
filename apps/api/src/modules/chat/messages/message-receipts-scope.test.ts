import { describe, expect, it } from 'vitest';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import type { MessageRow } from './message-row.js';
import { MessageDtoMapper } from './message-dto.mapper.js';

const T0 = new Date('2026-11-19T09:00:00Z');
const T2 = new Date('2026-11-19T11:00:00Z');

function member(overrides: Partial<MemberRow> = {}): MemberRow {
  const lastReadSeq = overrides.lastReadSeq ?? 0n;
  const lastReadAt = overrides.lastReadAt ?? null;
  return {
    conversationId: 'conv-1',
    userId: 'peer-1',
    role: 'member',
    lastReadSeq,
    lastReadAt,
    lastFeedReadSeq: lastReadSeq,
    lastFeedReadAt: lastReadAt,
    joinedAt: T0,
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
    ...overrides,
  };
}

function row(overrides: Partial<MessageRow> = {}): MessageRow {
  return {
    id: 'm-1',
    conversationId: 'conv-1',
    seq: 5n,
    authorId: 'me-1',
    clientMessageId: '',
    text: 'текст',
    kind: 'text',
    payload: null,
    replyToId: null,
    replySnapshot: null,
    threadRootId: null,
    fwdConversationId: null,
    fwdMessageId: null,
    fwdAuthorId: null,
    fwdThreadRootId: null,
    editedAt: null,
    deletedAt: null,
    obliterated: false,
    urgent: false,
    mentionedUserIds: null,
    everMentionedUserIds: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

type ThreadCursors = ReadonlyMap<
  string,
  { userId: string; lastReadSeq: bigint; lastReadAt: Date | null }[]
>;

/** Маппер с пустыми батчами и заданными курсорами тредов. */
function mapper(threadCursors: ThreadCursors = new Map()): MessageDtoMapper {
  const messages = {
    reactionsFor: async () => [],
    attachmentsFor: async () => [],
    threadReplyCounts: async () => [],
    findByIds: async () => [],
  };
  const threadReads = { readCursorsFor: async () => threadCursors };
  return new MessageDtoMapper(
    messages as never,
    messages as never,
    { pinnedIds: async () => new Set<string>() } as never,
    threadReads as never,
    {
      findRefs: async (ids: string[]) =>
        ids.map((id) => ({ id, displayName: id, avatarUrl: null })),
    } as never,
    new SignedUrlService({ STORAGE_URL_SECRET: 'test-secret-32-chars-aaaaaaaaaaaa' }),
    { previewsForUrls: async () => new Map() } as never,
  );
}

/**
 * #971: квитанции «Просмотрено» живут по области чтения — чтение обсуждения
 * не делает сотрудника просмотревшим ленту канала, и наоборот.
 */
describe('квитанции по областям чтения (#971)', () => {
  const feedRow = row({ id: 'post-1', threadRootId: null });
  const threadRow = row({ id: 'reply-1', threadRootId: 'root-1', seq: 6n });

  it('чтение только обсуждения: в ленте не «Просмотрено»', async () => {
    // Курсор беседы ушёл (читал тред), курсор ленты — нет.
    const members = [
      member({ userId: 'me-1' }),
      member({
        userId: 'reader',
        lastReadSeq: 9n,
        lastReadAt: T2,
        lastFeedReadSeq: 0n,
        lastFeedReadAt: null,
      }),
    ];
    const dtos = await mapper().toDtos([feedRow], { viewerId: 'me-1', members });
    expect(dtos[0]?.readBy).toEqual([]);
  });

  it('лента прочитана: в «Просмотрено» ленты есть, в ответах треда — нет', async () => {
    const members = [
      member({ userId: 'me-1' }),
      member({
        userId: 'reader',
        lastReadSeq: 9n,
        lastReadAt: T2,
        lastFeedReadSeq: 9n,
        lastFeedReadAt: T2,
      }),
    ];
    const dtos = await mapper().toDtos([feedRow, threadRow], { viewerId: 'me-1', members });
    expect(dtos[0]?.readBy.map((r) => r.id)).toEqual(['reader']);
    // Ответ треда без watermark-а треда — читателей треда нет.
    expect(dtos[1]?.readBy).toEqual([]);
  });

  it('тред прочитан: «Просмотрено» под ответом — по watermark треда', async () => {
    const members = [
      member({ userId: 'me-1' }),
      member({ userId: 'reader', lastReadSeq: 0n, lastReadAt: null }),
    ];
    const threadCursors: ThreadCursors = new Map([
      ['root-1', [{ userId: 'reader', lastReadSeq: 9n, lastReadAt: T2 }]],
    ]);
    const dtos = await mapper(threadCursors).toDtos([threadRow], { viewerId: 'me-1', members });
    expect(dtos[0]?.readBy.map((r) => r.id)).toEqual(['reader']);
  });

  it('групповой чат (#1569): чужое сообщение даёт единый readBy всем участникам (readAt=null), а в direct readBy=[]', async () => {
    const T1 = new Date('2026-11-19T10:00:00Z');
    const members = [
      member({ userId: 'author-1', lastReadSeq: 5n, lastReadAt: T0 }),
      member({ userId: 'b', lastReadSeq: 5n, lastReadAt: T2 }),
      member({ userId: 'a', lastReadSeq: 5n, lastReadAt: T1 }),
      member({ userId: 'me-1', lastReadSeq: 5n, lastReadAt: T2 }),
      member({ userId: 'unread-1', lastReadSeq: 2n, lastReadAt: T2 }),
    ];
    const foreign = row({ id: 'm-foreign', authorId: 'author-1', seq: 5n });
    for (const viewerId of ['author-1', 'me-1', 'unread-1']) {
      const [dto] = await mapper().toDtos([foreign], {
        viewerId,
        members,
        conversationType: 'group',
      });
      expect(dto?.readBy.map((r) => r.id)).toEqual(['a', 'b', 'me-1']);
      expect(dto?.readAt).toBe(viewerId === 'author-1' ? T1.toISOString() : null);
    }
    const [directDto] = await mapper().toDtos([foreign], {
      viewerId: 'me-1',
      members,
      conversationType: 'direct',
    });
    expect(directDto?.readAt).toBeNull();
    expect(directDto?.readBy).toEqual([]);
  });

  it('skipReadBy=true (#1569): для списка бесед сохраняет readAt и отдаёт пустой readBy без подгрузки типов', async () => {
    const T1 = new Date('2026-11-19T10:00:00Z');
    const members = [
      member({ userId: 'author-1', lastReadSeq: 5n, lastReadAt: T0 }),
      member({ userId: 'peer-1', lastReadSeq: 5n, lastReadAt: T1 }),
    ];
    const own = row({ id: 'm-own', authorId: 'author-1', seq: 5n });
    const [dto] = await mapper().toDtos([own], {
      viewerId: 'author-1',
      members,
      skipReadBy: true,
    });
    expect(dto?.readAt).toBe(T1.toISOString());
    expect(dto?.readBy).toEqual([]);
  });
});
