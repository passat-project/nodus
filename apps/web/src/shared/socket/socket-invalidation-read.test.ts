// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { resetTaskUnreadDedupe } from '../tasks/task-unread-cache.js';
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
      getQueryCache: vi.fn(() => ({
        findAll: vi.fn((): { queryKey: unknown[] }[] => []),
      })),
    },
    invalidateQueries,
  };
}

function envelope(payload: Record<string, unknown>): RealtimeEnvelope {
  return { type: 'chat.message_read', payload, seq: 1, ts: '2026-12-25T11:46:00.000Z' };
}

afterEach(() => {
  resetRecentInvalidations();
  resetTaskUnreadDedupe();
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

  it('свой chat.message_read с taskId патчит кэш и инвалидирует counters/my_unread только при remaining === 0 (#2028)', () => {
    vi.useFakeTimers();
    const me = '00000000-0000-4000-8000-000000000001';
    useAuthStore.setState({
      user: { id: me, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
    });
    const { client, invalidateQueries } = fakeQueryClient(false);
    client.getQueryCache.mockReturnValue({
      findAll: vi.fn((opts?: { queryKey?: unknown[] }) => {
        if (opts?.queryKey?.[1] === 'stages') {
          return [
            { queryKey: ['tasks', 'stages', { mode: 'my_unread' }] },
            { queryKey: ['tasks', 'stages', { mode: 'all_mine' }] },
          ];
        }
        if (opts?.queryKey?.[1] === 'kanban') {
          return [{ queryKey: ['tasks', 'kanban', 'board:my_unread', 'stage-1'] }];
        }
        if (opts?.queryKey?.[1] === 'list-pages') {
          return [
            { queryKey: ['tasks', 'list-pages', { mode: 'my_unread' }] },
            {
              queryKey: [
                'tasks',
                'list-pages',
                { projectId: 'p-1' },
                'card-tab-scope',
                null,
                { taskFilter: { mode: 'my_unread' } },
              ],
            },
          ];
        }
        return [];
      }),
    });
    const invalidator = createRealtimeInvalidator(client as never);
    // При remaining > 0 счётчики задач не рефетчатся (экономия на прокрутке длинного чата).
    invalidator.handle(
      envelope({
        conversationId: CONV,
        taskId: 't-read-1',
        userId: me,
        upToSeq: 5,
        unread: { urgent: 0, important: 0, normal: 2 },
      }),
    );
    vi.advanceTimersByTime(1_500);
    expect(client.setQueriesData).toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['tasks', 'counters'] });

    // При remaining === 0 обновляются counters и ТОЛЬКО my_unread (all_mine stages не трогаются).
    invalidator.handle(
      envelope({
        conversationId: CONV,
        taskId: 't-read-1',
        userId: me,
        upToSeq: 10,
        unread: { urgent: 0, important: 0, normal: 0 },
      }),
    );
    vi.advanceTimersByTime(1_500);
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['tasks', 'counters']));
    expect(keys).toContain(JSON.stringify(['tasks', 'stages', { mode: 'my_unread' }]));
    expect(keys).not.toContain(JSON.stringify(['tasks', 'stages', { mode: 'all_mine' }]));
    expect(keys).toContain(JSON.stringify(['tasks', 'kanban', 'board:my_unread', 'stage-1']));
    expect(keys).toContain(JSON.stringify(['tasks', 'list-pages', { mode: 'my_unread' }]));
    expect(keys).toContain(
      JSON.stringify([
        'tasks',
        'list-pages',
        { projectId: 'p-1' },
        'card-tab-scope',
        null,
        { taskFilter: { mode: 'my_unread' } },
      ]),
    );
    invalidator.dispose();
    vi.useRealTimers();
    useAuthStore.setState({ user: null });
  });

  it('чужой chat.message_sent с taskId патчит кэш и обновляет my_unread, но пропускает snoozed (#2028)', () => {
    vi.useFakeTimers();
    const me = '00000000-0000-4000-8000-000000000001';
    useAuthStore.setState({
      user: { id: me, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
    });
    const { client, invalidateQueries } = fakeQueryClient(false);
    client.getQueryCache.mockReturnValue({
      findAll: vi.fn((opts?: { queryKey?: unknown[] }) => {
        if (opts?.queryKey?.[1] === 'kanban') {
          return [{ queryKey: ['tasks', 'kanban', 'board:my_unread', 'stage-1'] }];
        }
        if (opts?.queryKey?.[1] === 'list-pages') {
          return [{ queryKey: ['tasks', 'list-pages', { mode: 'my_unread' }] }];
        }
        return [];
      }),
    });
    const invalidator = createRealtimeInvalidator(client as never);
    const sent: RealtimeEnvelope = {
      type: 'chat.message_sent',
      payload: {
        conversationId: CONV,
        taskId: 't-sent-1',
        messageId: 'm-sent-1',
        authorId: 'other-user',
        kind: 'text',
        seq: 3,
      },
      seq: 2,
      ts: '2026-12-25T11:46:10.000Z',
    };
    invalidator.handle(sent);
    invalidator.handle(sent);
    vi.advanceTimersByTime(1_500);
    expect(client.setQueriesData).toHaveBeenCalled();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['tasks', 'counters']));
    expect(keys).toContain(JSON.stringify(['tasks', 'kanban', 'board:my_unread', 'stage-1']));
    expect(keys).toContain(JSON.stringify(['tasks', 'list-pages', { mode: 'my_unread' }]));
    invalidator.dispose();
    vi.useRealTimers();
    useAuthStore.setState({ user: null });
  });

  it('чужой chat.message_sent в snoozed-беседу задачи не гадает +1, а дотягивает задачу с сервера (#2028)', () => {
    vi.useFakeTimers();
    const me = '00000000-0000-4000-8000-000000000001';
    useAuthStore.setState({
      user: { id: me, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
    });
    const { client, invalidateQueries } = fakeQueryClient(false);
    client.getQueriesData.mockImplementation(((filter?: { queryKey?: unknown[] }) =>
      filter?.queryKey?.[0] === 'chat' && filter?.queryKey?.[1] === 'conversations'
        ? [
            [
              ['chat', 'conversations'],
              { items: [{ id: CONV, type: 'task', snoozed: true, task: { id: 't-snoozed' } }] },
            ],
          ]
        : []) as never);
    client.getQueryCache.mockReturnValue({
      findAll: vi.fn((opts?: { queryKey?: unknown[] }) => {
        if (opts?.queryKey?.[1] === 'kanban') {
          return [
            {
              queryKey: ['tasks', 'kanban', 'board:my_unread', 'stage-1'],
              state: { data: { items: [] } },
            },
            {
              queryKey: ['tasks', 'kanban', 'board:all_mine', 'stage-1'],
              state: { data: { items: [{ id: 't-snoozed', unreadCommentsCount: 0 }] } },
            },
          ];
        }
        return [];
      }) as never,
    });
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle({
      type: 'chat.message_sent',
      payload: {
        conversationId: CONV,
        taskId: 't-snoozed',
        messageId: 'm-snoozed-1',
        authorId: 'other-user',
        kind: 'text',
        seq: 5,
      },
      seq: 3,
      ts: '2026-12-25T11:46:15.000Z',
    });
    vi.advanceTimersByTime(1_500);
    // При snoozed=true локальный +1 не делается — витрина с задачей и counters перечитываются с сервера.
    expect(client.setQueriesData).not.toHaveBeenCalled();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['tasks', 'counters']));
    expect(keys).toContain(JSON.stringify(['tasks', 'kanban', 'board:my_unread', 'stage-1']));
    expect(keys).toContain(JSON.stringify(['tasks', 'kanban', 'board:all_mine', 'stage-1']));
    invalidator.dispose();
    vi.useRealTimers();
    useAuthStore.setState({ user: null });
  });
});
