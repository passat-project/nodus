// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

vi.mock('../desktop/desktop-bridge.js', () => ({
  desktopDismissPopups: vi.fn(async () => undefined),
}));
vi.mock('./notification-bridge.js', () => ({
  notificationMessagesRead: vi.fn(),
}));

const CONV = '00000000-0000-4000-8000-0000000000c1';

function fakeQueryClient() {
  const invalidateQueries = vi.fn();
  return {
    client: {
      invalidateQueries,
      getQueryData: vi.fn(() => undefined),
      setQueriesData: vi.fn(),
      setQueryData: vi.fn(),
      getQueriesData: vi.fn(() => []),
      getQueryCache: vi.fn(() => ({ findAll: () => [] })),
    },
    invalidateQueries,
  };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

afterEach(() => {
  resetRecentInvalidations();
  vi.clearAllMocks();
});

describe('createRealtimeInvalidator: company_member_joined (#1590)', () => {
  it('обновляет список/сводку только для company_member_joined, а обычный system молчит', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    const sysBase = {
      id: 'm-sys',
      conversationId: CONV,
      seq: 2,
      author: {
        id: '00000000-0000-4000-8000-000000000000',
        displayName: 'Система',
        avatarUrl: null,
      },
      text: 'системное сообщение',
      attachments: [],
      reactions: [],
      replyToId: null,
      reply: null,
      threadRootId: null,
      editedAt: null,
      deletedAt: null,
      urgent: false,
      mentionedUserIds: [],
      createdAt: '2026-09-26T10:00:00Z',
    };

    invalidator.handle(
      envelope('chat.message_sent', {
        conversationId: CONV,
        message: { ...sysBase, kind: 'system', block: { kind: 'system', event: 'chat_renamed' } },
      }),
    );
    vi.advanceTimersByTime(1_500);
    const regularKeys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(regularKeys).not.toContain(JSON.stringify(['chat', 'conversations']));
    expect(regularKeys).not.toContain(JSON.stringify(['chat', 'conversations', 'unread-summary']));
    invalidateQueries.mockClear();

    invalidator.handle(
      envelope('chat.message_sent', {
        conversationId: CONV,
        message: {
          ...sysBase,
          id: 'm-welcome',
          seq: 3,
          kind: 'system',
          block: { kind: 'system', event: 'company_member_joined', userName: 'Анна' },
        },
      }),
    );
    vi.advanceTimersByTime(1_500);
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['chat', 'conversations']));
    invalidator.dispose();
    vi.useRealTimers();
  });
});
