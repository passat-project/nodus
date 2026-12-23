import { describe, expect, it, vi } from 'vitest';

import type { MessageRow } from './message-row.js';
import { forwardSourceAccessor } from './message-forward-access.js';
import { buildForwardedFrom } from './message-reply-preview.js';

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

const refs = new Map([['src-author', { id: 'src-author', displayName: 'Анна', avatarUrl: null }]]);
const fwdRow = fullRow({
  fwdConversationId: 'src-conv',
  fwdMessageId: 'src-msg',
  fwdAuthorId: 'src-author',
});

describe('buildForwardedFrom — скрытие указателей на источник (#1560)', () => {
  it('строка без пересылки — null', () => {
    expect(buildForwardedFrom(fullRow(), refs)).toBeNull();
  });

  it('не-участник источника (sourceAccessible=false): автор сохранён, указатели null (I8)', () => {
    expect(buildForwardedFrom(fwdRow, refs, false)).toEqual({
      author: { id: 'src-author', displayName: 'Анна', avatarUrl: null },
      conversationId: null,
      messageId: null,
      threadRootId: null,
    });
  });

  it('участник источника (по умолчанию true): указатели на месте — переход к оригиналу', () => {
    expect(buildForwardedFrom(fwdRow, refs)).toEqual({
      author: { id: 'src-author', displayName: 'Анна', avatarUrl: null },
      conversationId: 'src-conv',
      messageId: 'src-msg',
      threadRootId: null,
    });
  });
});

describe('forwardSourceAccessor — батч-предикат доступа (#1560)', () => {
  it('пересылок в батче нет: предикат true, репозиторий не вызывается (ноль запросов)', async () => {
    const repo = { accessibleConversationIds: vi.fn(async () => new Set<string>()) };
    const access = await forwardSourceAccessor(repo as never, 'me-1', [
      fullRow(),
      fullRow({ id: 'm-2' }),
    ]);
    expect(access(fullRow())).toBe(true);
    expect(repo.accessibleConversationIds).not.toHaveBeenCalled();
  });

  it('есть пересылки: один батч-запрос с дедупом; участнику true, не-участнику false', async () => {
    const repo = { accessibleConversationIds: vi.fn(async () => new Set<string>(['src-1'])) };
    const rows = [
      fullRow({ fwdConversationId: 'src-1' }),
      fullRow({ id: 'm-2', fwdConversationId: 'src-1' }),
    ];
    const access = await forwardSourceAccessor(repo as never, 'me-1', rows);
    expect(repo.accessibleConversationIds).toHaveBeenCalledTimes(1);
    expect(repo.accessibleConversationIds).toHaveBeenCalledWith('me-1', ['src-1']);
    expect(access(rows[0]!)).toBe(true);
    expect(access(rows[1]!)).toBe(true);
    // Источник, которого нет в ответе репозитория: не-участник → указатели скроются.
    expect(access(fullRow({ id: 'm-3', fwdConversationId: 'src-secret' }))).toBe(false);
  });
});
