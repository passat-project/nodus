// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

vi.mock('../desktop/desktop-bridge.js', () => ({
  desktopDismissPopups: vi.fn(async () => undefined),
  isDesktopShell: vi.fn(() => false),
}));
vi.mock('./notification-bridge.js', () => ({
  notificationMessagesRead: vi.fn(),
}));

const CONV = '00000000-0000-4000-8000-0000000000c1';

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-12-23T12:00:00.000Z' };
}

afterEach(() => {
  resetRecentInvalidations();
  vi.clearAllMocks();
});

/**
 * Регресс-тест WS-пересылки (#1560, ревью PR #1656): широковещательный
 * `toFreshDto` скрывает `forwardedFrom.conversationId/messageId` (`null`),
 * чтобы не утечь не-участникам источника через WS. Даже если `applySentMessage`
 * вставил сообщение в кэш мгновенно (seq подряд), клиент обязан догрузить
 * ленту по REST (`toDtos`), чтобы онлайн-участники источника могли перейти к оригиналу.
 */
describe('createRealtimeInvalidator — пересланные сообщения (#1560)', () => {
  it('message_sent с forwardedFrom: даже при локальном применении (seq подряд) рефечит ленту', () => {
    vi.useFakeTimers();
    const invalidateQueries = vi.fn();
    const setQueryData = vi.fn();
    const cachedPage = {
      items: [{ id: 'm-1', conversationId: CONV, seq: 1 }],
      nextCursor: null,
    };
    const client = {
      invalidateQueries,
      getQueryData: vi.fn((key: unknown[]) => (key[1] === 'messages' ? cachedPage : undefined)),
      setQueriesData: vi.fn(),
      setQueryData,
      getQueriesData: vi.fn(() => []),
      getQueryCache: vi.fn(() => ({ findAll: () => [] })),
    };

    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope('chat.message_sent', {
        conversationId: CONV,
        messageId: 'm-2',
        seq: 2,
        message: {
          id: 'm-2',
          conversationId: CONV,
          seq: 2,
          clientMessageId: 'c-2',
          author: { id: 'u-2', displayName: 'Коллега', avatarUrl: null },
          text: 'переслано',
          kind: 'text',
          forwardedFrom: {
            author: { id: 'u-3', displayName: 'Автор', avatarUrl: null },
            conversationId: null,
            messageId: null,
            threadRootId: null,
          },
          replyToId: null,
          reply: null,
          deletedAt: null,
          pinned: false,
          threadRootId: null,
          threadRepliesCount: 0,
          reactions: [],
          attachments: [],
          editedAt: null,
          readAt: null,
          readBy: [],
          urgent: false,
          mentionedUserIds: [],
          linkPreview: null,
          createdAt: '2026-12-23T12:00:00Z',
        },
      }),
    );
    vi.advanceTimersByTime(1_500);

    expect(setQueryData).toHaveBeenCalled();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    invalidator.dispose();
    vi.useRealTimers();
  });
});
