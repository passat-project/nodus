import { describe, expect, it } from 'vitest';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import type { MessageRow } from './message-row.js';

/**
 * Персонализация forwardedFrom в DTO (#1560): указатели на беседу-источник
 * видит только участник источника (I8); broadcast toFreshDto скрыт всем —
 * персонализированный переход возвращает REST-загрузка ленты (toDtos).
 */

const T0 = new Date('2026-09-24T09:00:00Z');

function fullRow(overrides: Partial<MessageRow> = {}): MessageRow {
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

function stubMapper(accessible: Set<string>): MessageDtoMapper {
  const messages = {
    reactionsFor: async () => [],
    attachmentsFor: async () => [],
    threadReplyCounts: async () => [],
    findByIds: async () => [] as MessageRow[],
    accessibleConversationIds: async () => accessible,
  };
  const pins = { pinnedIds: async () => new Set<string>() };
  const threadReads = { readCursorsFor: async () => new Map() };
  const profiles = {
    findRefs: async (ids: string[]) => ids.map((id) => ({ id, displayName: id, avatarUrl: null })),
  };
  return new MessageDtoMapper(
    messages as never,
    messages as never, // реакции: тот же мок (метод reactionsFor)
    pins as never,
    threadReads as never,
    profiles as never,
    new SignedUrlService({ STORAGE_URL_SECRET: 'test-secret-32-chars-aaaaaaaaaaaa' }),
    { previewsForUrls: async () => new Map() } as never,
  );
}

const members = [
  { conversationId: 'conv-1', userId: 'me-1', lastReadSeq: 5n, lastReadAt: T0 },
] as MemberRow[];

const fwdRow = fullRow({
  fwdConversationId: 'src-conv',
  fwdMessageId: 'src-msg',
  fwdAuthorId: 'src-author',
});

describe('персонализация forwardedFrom: доступ к беседе-источнику (#1560)', () => {
  it('не-участник источника: указатели скрыты, автор сохранён (I8)', async () => {
    const [dto] = await stubMapper(new Set<string>()).toDtos([fwdRow], {
      viewerId: 'me-1',
      members,
    });
    expect(dto?.forwardedFrom).toMatchObject({
      conversationId: null,
      messageId: null,
      threadRootId: null,
    });
    expect(dto?.forwardedFrom?.author.id).toBe('src-author');
  });

  it('участник источника: указатели на месте — переход к оригиналу доступен', async () => {
    const [dto] = await stubMapper(new Set(['src-conv'])).toDtos([fwdRow], {
      viewerId: 'me-1',
      members,
    });
    expect(dto?.forwardedFrom).toMatchObject({ conversationId: 'src-conv', messageId: 'src-msg' });
  });

  it('broadcast toFreshDto (chat.message_sent): указатели скрыты всем — DTO не привязан к зрителю', async () => {
    const dto = await stubMapper(new Set(['src-conv'])).toFreshDto(fwdRow, {
      viewerId: 'me-1',
      members,
      replyOriginal: null,
      attachments: [],
    });
    expect(dto.forwardedFrom).toMatchObject({ conversationId: null, messageId: null });
  });
});
