import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { upsertMessage } from './message-cache.js';

/** #1160: поздняя строка (надгробие из ответа DELETE) встаёт по seq, не в конец. */
const CONV = 'conv-1';

const msg = (id: string, seq: number): ChatMessage =>
  ({
    id,
    conversationId: CONV,
    seq,
    clientMessageId: id,
    author: { id: 'u1', displayName: 'Автор', avatarUrl: null },
    text: id,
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
    createdAt: '2026-12-01T10:00:00Z',
  }) as ChatMessage;

describe('upsertMessage: позиция новой строки (#1160)', () => {
  it('отсутствующая строка вставляется по seq, а не в конец', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.messages(CONV), {
      items: [msg('a', 10), msg('c', 30)],
      nextCursor: null,
    });

    upsertMessage(qc, CONV, msg('b', 20));

    const items = qc.getQueryData<{ items: ChatMessage[] }>(chatKeys.messages(CONV))!.items;
    expect(items.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('темпы (seq=0) остаются хвостом после подтверждённых', () => {
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.messages(CONV), {
      items: [msg('a', 10), msg('temp', 0)],
      nextCursor: null,
    });

    upsertMessage(qc, CONV, msg('b', 20));

    const items = qc.getQueryData<{ items: ChatMessage[] }>(chatKeys.messages(CONV))!.items;
    expect(items.map((m) => m.id)).toEqual(['a', 'b', 'temp']);
  });
});
