import { describe, expect, it } from 'vitest';

import { classifyUnreadBucket } from './ws-apply-conversations.js';

describe('classifyUnreadBucket (#1431)', () => {
  const meId = 'user-me';
  const baseMsg = {
    urgent: false,
    kind: 'text' as const,
    mentionedUserIds: [] as string[],
    replyToId: null as string | null,
    reply: null as { author: { id: string } | null } | null,
  };

  it('классифицирует срочные, личку, упоминания, ответы, системные, mute и following=false по правилам сервера', () => {
    // Urgent пробивает mute и following=false.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: true, following: false },
        { ...baseMsg, urgent: true } as never,
        meId,
      ),
    ).toBe('urgent');

    // Личка (не muted) -> important.
    expect(
      classifyUnreadBucket(
        { type: 'direct', muted: false, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('important');

    // @упоминание в группе с following=false -> important.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        { ...baseMsg, mentionedUserIds: [meId] } as never,
        meId,
      ),
    ).toBe('important');

    // Ответ на моё сообщение -> important.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        { ...baseMsg, replyToId: 'm1', reply: { author: { id: meId } } } as never,
        meId,
      ),
    ).toBe('important');

    // Ответ с неизвестным автором оригинала -> null (нужен рефетч списка).
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        { ...baseMsg, replyToId: 'm1', reply: { author: null } } as never,
        meId,
      ),
    ).toBeNull();

    // Системное сообщение (не text/poll) -> quiet.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        { ...baseMsg, kind: 'task_transition' } as never,
        meId,
      ),
    ).toBe('quiet');

    // Замьюченная беседа -> quiet.
    expect(
      classifyUnreadBucket(
        { type: 'direct', muted: true, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('quiet');

    // Обычное сообщение в группе с following=false -> none.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        baseMsg as never,
        meId,
      ),
    ).toBe('none');

    // Обычное сообщение в группе с following=true -> normal.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('normal');
  });
});
