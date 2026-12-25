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
const ROOT = '00000000-0000-4000-8000-0000000000r1';

/** Минимальный queryClient-шпион для проверки точечных инвалидаций `chat.message_read` (#1880). */
function fakeQueryClient(withCachedFeed: boolean) {
  const invalidateQueries = vi.fn();
  const getQueriesData = vi.fn(() =>
    withCachedFeed ? [[['chat', 'messages', CONV], { items: [] }]] : [],
  );
  return {
    client: {
      invalidateQueries,
      getQueryData: vi.fn(() => undefined),
      setQueriesData: vi.fn(),
      setQueryData: vi.fn(),
      getQueriesData,
      getQueryCache: vi.fn(() => ({ findAll: () => [] })),
    },
    invalidateQueries,
  };
}

function envelope(payload: Record<string, unknown>): RealtimeEnvelope {
  return { type: 'chat.message_read', payload, seq: 1, ts: '2026-12-25T11:46:00.000Z' };
}

afterEach(() => {
  resetRecentInvalidations();
  vi.clearAllMocks();
});

describe('socket-invalidation-read: адресная доставка квитанций (#1880)', () => {
  it('для закрытой беседы (нет кэша ленты) не запускает лишних рефетчей messages/threadStates', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient(false);
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope({
        conversationId: CONV,
        userId: 'unknown-reader',
        upToSeq: 5,
        readAt: '2026-12-25T11:46:00Z',
        threadRootId: null,
      }),
    );
    vi.advanceTimersByTime(1_500);
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('при открытом кэше ленты и неизвестном читателе рефечит messages, а threadStates — только для треда', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient(true);
    const invalidator = createRealtimeInvalidator(client as never);

    invalidator.handle(
      envelope({
        conversationId: CONV,
        userId: 'unknown-reader',
        upToSeq: 5,
        readAt: '2026-12-25T11:46:00Z',
        threadRootId: null,
      }),
    );
    vi.advanceTimersByTime(1_500);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).not.toHaveBeenCalledWith({
      queryKey: ['chat', 'threadStates', CONV],
    });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['chat', 'conversations'] });

    invalidateQueries.mockClear();
    invalidator.handle(
      envelope({
        conversationId: CONV,
        userId: 'unknown-reader',
        upToSeq: 7,
        readAt: '2026-12-25T11:46:05Z',
        threadRootId: ROOT,
      }),
    );
    vi.advanceTimersByTime(1_500);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'threadStates', CONV] });
    invalidator.dispose();
    vi.useRealTimers();
  });
});
