import { describe, expect, it } from 'vitest';

import {
  buildInsertsFromEditedEvent,
  buildInsertsFromMessageEvent,
} from './notification-builders.js';
import { PREVIEW_MAX } from './notifications.repository.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const MSG = '00000000-0000-4000-8000-0000000000d1';
const AUTHOR = '00000000-0000-4000-8000-0000000000a1';
const ALICE = '00000000-0000-4000-8000-0000000000a2';
const EVENT_ID = '00000000-0000-4000-8000-0000000000e1';

const state = {
  type: 'group' as const,
  title: 'Проект',
  members: [
    { userId: AUTHOR, muted: false },
    { userId: ALICE, muted: false },
  ],
};

function event(overrides: { text?: string; urgent?: boolean } = {}) {
  return {
    id: EVENT_ID,
    payload: {
      conversationId: CONV,
      messageId: MSG,
      seq: 7,
      authorId: AUTHOR,
      threadRootId: null,
      urgent: overrides.urgent ?? false,
      mentionedUserIds: [],
      message: { text: overrides.text ?? 'Привет' },
    },
  };
}

describe('buildInsertsFromMessageEvent (чистый сборщик)', () => {
  it('строка на каждого адресата кроме автора, с источником и event_id', () => {
    const rows = buildInsertsFromMessageEvent(event(), state, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: ALICE,
      source_type: 'conversation',
      source_id: CONV,
      source_seq: 7n,
      actor_id: AUTHOR,
      preview: 'Привет',
      urgent_text: null,
      conversation_title: 'Проект',
      message_id: MSG,
      event_id: EVENT_ID,
    });
  });

  it('превью без токенов упоминаний и обрезано; важное несёт полный текст', () => {
    const long = `@[Анна](user:${ALICE}) ${'x'.repeat(PREVIEW_MAX + 50)}`;
    const [row] = buildInsertsFromMessageEvent(event({ text: long, urgent: true }), state, []);
    expect(row!.preview).not.toContain('user:');
    expect(row!.preview!.length).toBe(PREVIEW_MAX);
    expect(row!.priority).toBe('urgent');
    expect(row!.urgent_text!.length).toBeGreaterThan(PREVIEW_MAX);
  });

  it('пустой текст — превью null', () => {
    const [row] = buildInsertsFromMessageEvent(event({ text: '' }), state, []);
    expect(row!.preview).toBeNull();
  });

  it('прочитавший до seq строку не получает; более новое — получает (#771)', () => {
    const readUpTo7 = {
      ...state,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        { userId: ALICE, muted: false, lastReadSeq: 7, lastReadAt: '2026-12-01T10:00:00Z' },
      ],
    };
    expect(buildInsertsFromMessageEvent(event(), readUpTo7, [])).toHaveLength(0);

    // Курсор на единицу меньше seq — сообщение для получателя новое.
    const readUpTo6 = {
      ...state,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        { userId: ALICE, muted: false, lastReadSeq: 6, lastReadAt: '2026-12-01T10:00:00Z' },
      ],
    };
    expect(buildInsertsFromMessageEvent(event(), readUpTo6, [])).toHaveLength(1);
  });

  it('тихая правка не будит никого; громкая (notifyReaders=true) — только прочитавших до правки (#771, #1624)', () => {
    const quietEdit = {
      id: EVENT_ID,
      payload: {
        conversationId: CONV,
        messageId: MSG,
        authorId: AUTHOR,
        text: 'Опечатка',
        seq: 7,
        editedAt: '2026-12-01T10:00:00.000Z',
      },
    };
    const loudEdit = {
      ...quietEdit,
      payload: { ...quietEdit.payload, notifyReaders: true },
    };
    const readAfter = {
      ...state,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        {
          userId: ALICE,
          muted: false,
          lastReadSeq: 7,
          lastReadAt: '2026-12-01T10:05:00.000Z',
        },
      ],
    };
    expect(buildInsertsFromEditedEvent(loudEdit, readAfter, [])).toHaveLength(0);

    const readBefore = {
      ...readAfter,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        {
          userId: ALICE,
          muted: false,
          lastReadSeq: 7,
          lastReadAt: '2026-12-01T09:55:00.000Z',
        },
      ],
    };
    // Тихая правка никого не будит.
    expect(buildInsertsFromEditedEvent(quietEdit, readBefore, [])).toHaveLength(0);
    // Громкая правка создаёт `chat.message_edited` с priority=medium для прочитавшего до правки.
    const rows = buildInsertsFromEditedEvent(loudEdit, readBefore, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: ALICE,
      kind: 'chat.message_edited',
      priority: 'medium',
    });

    // Нечитавший (`lastReadSeq < seq`) не получает уведомление даже при громкой правке.
    const unreadMember = {
      ...state,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        { userId: ALICE, muted: false, lastReadSeq: 4, lastReadAt: '2026-12-01T09:55:00.000Z' },
      ],
    };
    expect(buildInsertsFromEditedEvent(loudEdit, unreadMember, [])).toHaveLength(0);

    // Исторический читатель (`lastReadSeq >= seq`, `lastReadAt == null`) уведомляется.
    const legacyReader = {
      ...state,
      members: [
        { userId: AUTHOR, muted: false, lastReadSeq: 0, lastReadAt: null },
        { userId: ALICE, muted: false, lastReadSeq: 7, lastReadAt: null },
      ],
    };
    expect(buildInsertsFromEditedEvent(loudEdit, legacyReader, [])).toHaveLength(1);

    // Отписанный от `project_node` (`following === false`) громкую правку не получает.
    const unfollowedNode = {
      type: 'project_node' as const,
      title: 'Папка',
      members: [
        { userId: AUTHOR, muted: false, following: true, lastReadSeq: 7, lastReadAt: null },
        { userId: ALICE, muted: false, following: false, lastReadSeq: 7, lastReadAt: null },
      ],
    };
    expect(buildInsertsFromEditedEvent(loudEdit, unfollowedNode, [])).toHaveLength(0);

    // Новое `@упоминание` работает даже при тихой правке и для нечитавшего.
    const quietMention = {
      ...quietEdit,
      payload: {
        ...quietEdit.payload,
        mentionedUserIds: [ALICE],
        directMentionedUserIds: [ALICE],
        previousMentionedUserIds: [],
      },
    };
    const mentionRows = buildInsertsFromEditedEvent(quietMention, unreadMember, []);
    expect(mentionRows).toHaveLength(1);
    expect(mentionRows[0]).toMatchObject({
      user_id: ALICE,
      kind: 'chat.mention',
      priority: 'high',
    });
  });
});
