import type { ChatMessage } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { classifyUnreadBucket } from './ws-apply-conversations.js';

/** Unit-тесты пробития `muted` `@упоминанием`/прямым `reply` и истечения `mutedUntil` (#2021). */
describe('classifyUnreadBucket: тишина и пробитие mute (#2021)', () => {
  it('пробивает muted @упоминанием/reply в группе, не пробивает в личке и уважает истёкший mutedUntil', () => {
    const me = 'user-me';
    const now = Date.parse('2026-12-29T12:00:00.000Z');
    const baseMsg = {
      urgent: false,
      kind: 'text' as const,
      block: null,
      mentionedUserIds: [] as string[],
      replyToId: null as string | null,
      reply: null as ChatMessage['reply'],
    };

    expect(
      classifyUnreadBucket(
        { type: 'group', muted: true, mutedUntil: null, following: true },
        baseMsg,
        me,
        now,
      ),
    ).toBe('quiet');
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: true, mutedUntil: null, following: true },
        { ...baseMsg, mentionedUserIds: [me] },
        me,
        now,
      ),
    ).toBe('important');
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: true, mutedUntil: null, following: true },
        {
          ...baseMsg,
          replyToId: 'm-1',
          reply: {
            messageId: 'm-1',
            author: { id: me, displayName: 'Я', avatarUrl: null },
            snippet: 'Оригинал',
            quoteText: null,
          } as unknown as ChatMessage['reply'],
        },
        me,
        now,
      ),
    ).toBe('important');

    // В замьюченной личке цитата на моё сообщение НЕ пробивает mute (согласованно с сервером).
    expect(
      classifyUnreadBucket(
        { type: 'direct', muted: true, mutedUntil: null, following: true },
        {
          ...baseMsg,
          replyToId: 'm-1',
          reply: {
            messageId: 'm-1',
            author: { id: me, displayName: 'Я', avatarUrl: null },
            snippet: 'Оригинал',
            quoteText: null,
          } as unknown as ChatMessage['reply'],
        },
        me,
        now,
      ),
    ).toBe('quiet');

    // После истечения mutedUntil тишина снимается автоматически без F5 даже при stale muted: true.
    expect(
      classifyUnreadBucket(
        {
          type: 'group',
          muted: true,
          mutedUntil: '2026-12-29T11:00:00.000Z',
          following: true,
        },
        baseMsg,
        me,
        now,
      ),
    ).toBe('normal');
  });
});
