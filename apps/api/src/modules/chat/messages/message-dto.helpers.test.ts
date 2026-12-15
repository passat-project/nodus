import { CHAT_SYSTEM_AUTHOR_ID } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { collectMessageUserIds, parseMessageBlock } from './message-dto.helpers.js';
import type { MessageRow } from './message-row.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';
const USER_3 = '33333333-3333-4333-8333-333333333333';
const READER_1 = '44444444-4444-4444-8444-444444444444';
const EXTRA_1 = '55555555-5555-4555-8555-555555555555';
const FILE_1 = '66666666-6666-4666-8666-666666666666';

/** Создаёт минимальную валидную строку MessageRow для тестов хелперов DTO. */
function makeMessageRow(over: Partial<MessageRow> = {}): MessageRow {
  const now = new Date('2026-12-15T10:00:00.000Z');
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    seq: 1n,
    authorId: USER_1,
    clientMessageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    text: 'Текст',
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
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe('message-dto.helpers (#495)', () => {
  it('collectMessageUserIds собирает авторов, replySnapshot.authorId, fwdAuthorId и исключает CHAT_SYSTEM_AUTHOR_ID', () => {
    const rows: MessageRow[] = [
      makeMessageRow({
        authorId: USER_1,
        replySnapshot: { authorId: USER_2, text: 'Цитата' },
        fwdAuthorId: USER_3,
      }),
      makeMessageRow({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        authorId: CHAT_SYSTEM_AUTHOR_ID,
        replySnapshot: { authorId: CHAT_SYSTEM_AUTHOR_ID, text: 'Системная' },
        fwdAuthorId: CHAT_SYSTEM_AUTHOR_ID,
      }),
      makeMessageRow({
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        authorId: USER_1,
        replySnapshot: null,
        fwdAuthorId: null,
      }),
    ];

    const ids = collectMessageUserIds(rows, new Set([READER_1]), new Set([EXTRA_1, USER_1]));

    expect(ids).toContain(READER_1);
    expect(ids).toContain(EXTRA_1);
    expect(ids).toContain(USER_1);
    expect(ids).toContain(USER_2);
    expect(ids).toContain(USER_3);
    expect(ids).not.toContain(CHAT_SYSTEM_AUTHOR_ID);
    expect(new Set(ids).size).toBe(5);
  });

  it('parseMessageBlock возвращает null без предупреждения для kind=text или payload=null', () => {
    const warn = vi.fn();
    const validSystemPayload = {
      kind: 'system',
      event: 'task_files_changed',
      entity: 'task',
      action: 'removed',
      files: [{ fileId: FILE_1, name: 'doc.pdf' }],
    };

    expect(
      parseMessageBlock(makeMessageRow({ kind: 'text', payload: validSystemPayload }), warn),
    ).toBeNull();
    expect(parseMessageRowNull(warn)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('parseMessageBlock разбирает валидный системный блок без вызова warn', () => {
    const warn = vi.fn();
    const payload = {
      kind: 'system',
      event: 'task_files_changed',
      entity: 'task',
      action: 'removed',
      files: [{ fileId: FILE_1, name: 'doc.pdf' }],
    };

    const block = parseMessageBlock(makeMessageRow({ kind: 'system', payload }), warn);

    expect(block).toEqual(payload);
    expect(warn).not.toHaveBeenCalled();
  });

  it('parseMessageBlock логирует предупреждение и возвращает null при битом payload', () => {
    const warn = vi.fn();
    const row = makeMessageRow({
      kind: 'system',
      payload: { kind: 'system', event: 'broken_unknown_event' },
    });

    const block = parseMessageBlock(row, warn);

    expect(block).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ messageId: row.id, kind: 'system' }, expect.any(String));
  });
});

/** Проверяет кейс не-текстового сообщения с отсутствующим payload. */
function parseMessageRowNull(
  warn: (meta: { messageId: string; kind: string }, msg: string) => void,
) {
  return parseMessageBlock(makeMessageRow({ kind: 'system', payload: null }), warn);
}
