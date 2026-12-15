// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { desktopDismissPopups } from '../desktop/desktop-bridge.js';
import { useCommentsLive } from '../tasks/comments-live.js';
import { notificationMessagesRead } from './notification-bridge.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

vi.mock('../desktop/desktop-bridge.js', () => ({
  desktopDismissPopups: vi.fn(async () => undefined),
}));
vi.mock('./notification-bridge.js', () => ({
  notificationMessagesRead: vi.fn(),
}));

/** queryClient-шпион: фиксирует инвалидированные ключи; кэшей нет (ws-apply
 *  вернёт false — message_sent обязан дойти до коалесцированного рефеча). */
function fakeQueryClient() {
  const invalidateQueries = vi.fn();
  const getQueryData = vi.fn(() => undefined);
  // ws-apply патчеры зовут setQueriesData/setQueryData — кэшей нет, патч не применяется.
  const setQueriesData = vi.fn();
  const setQueryData = vi.fn();
  // Поиск беседы задачи по кэшам списка (#252) — кэшей нет.
  const getQueriesData = vi.fn(() => []);
  // Колонки досок в кэше (#322) — досок нет.
  const getQueryCache = vi.fn(() => ({ findAll: () => [] }));
  return {
    client: {
      invalidateQueries,
      getQueryData,
      setQueriesData,
      setQueryData,
      getQueriesData,
      getQueryCache,
    },
    invalidateQueries,
  };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

const CONV = '00000000-0000-4000-8000-0000000000c1';
const ME = '00000000-0000-4000-8000-0000000000me'.replace('me', '01');

/** Прокрутить ярусы окон батчера с учётом джиттера (feed 150+150 / list 600+800 мс, #1431). */
function flushWindows(): void {
  vi.advanceTimersByTime(1_500);
}

// Метки «перезапрошено своей мутацией» — модульное состояние: fake-таймеры
// каждого теста стартуют с одной и той же секунды, без сброса окно TTL
// предыдущего теста гасило бы инвалидацию следующего.
afterEach(() => {
  resetRecentInvalidations();
  vi.clearAllMocks();
});

describe('createRealtimeInvalidator (коалесцинг, раунд 3)', () => {
  it('message_sent без DTO в кэше: лента + состояния трэдов + список (по окнам)', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.message_sent', { conversationId: CONV }));
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'threadStates', CONV] });
    // Куст бесед — только списками (#1051): без find-or-create соседей.
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['chat', 'conversations'],
      exact: true,
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['chat', 'conversations', 'unread-summary'],
    });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['chat', 'conversations'] });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('poll-события: лента и «кто голосовал»; правка — ещё пин-бар и список бесед', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);

    invalidator.handle(envelope('chat.poll_vote', { conversationId: CONV }));
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['chat', 'poll-voters', CONV],
    });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['chat', 'pins', CONV] });

    invalidateQueries.mockClear();
    invalidator.handle(envelope('chat.poll_edited', { conversationId: CONV }));
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'pins', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['chat', 'conversations'],
      exact: true,
    });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('бурст 30 событий одной беседы: каждый ключ ОДИН раз за окно (гистерезис)', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    for (let i = 0; i < 30; i += 1) {
      invalidator.handle(envelope('chat.message_sent', { conversationId: CONV, seq: i + 1 }));
    }
    flushWindows();
    const calls = invalidateQueries.mock.calls.filter(
      (c) =>
        JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey) === '["chat","conversations"]',
    );
    expect(calls.length).toBe(1);
    const feed = invalidateQueries.mock.calls.filter(
      (c) => (c[0] as { queryKey: unknown[] }).queryKey[1] === 'messages',
    );
    expect(feed.length).toBe(1);
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('attachment_updated: лента беседы + файловые ключи вложения (#182)', () => {
    vi.useFakeTimers();
    const FILE = '00000000-0000-4000-8000-0000000000f1';
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope('chat.attachment_updated', { conversationId: CONV, fileId: FILE, version: 2 }),
    );
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['files', FILE] });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('message_read без кэша для патча: лента + состояния, список НЕ трогает', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.message_read', { conversationId: CONV, userId: 'reader-1' }));
    flushWindows();
    // Шторм квитанций (#124): список бесед на чужие read больше не инвалидируется.
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'threadStates', CONV] });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['chat', 'conversations'] });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('message_read СВОЙ — сводка догоняет, watermark гасит попапы/тосты (#771)', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      user: { id: ME, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
    });
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);

    // Без upToSeq/unreadCount точное число неизвестно — точечно перечитываются списки без сноса find-or-create (#1051).
    invalidator.handle(envelope('chat.message_read', { conversationId: CONV, userId: ME }));
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['chat', 'conversations'], exact: true }),
    );
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });

    vi.mocked(desktopDismissPopups).mockClear();
    vi.mocked(notificationMessagesRead).mockClear();
    invalidator.handle(
      envelope('chat.message_read', {
        conversationId: CONV,
        userId: ME,
        upToSeq: 7,
        unreadCount: 0,
      }),
    );
    flushWindows();
    expect(desktopDismissPopups).toHaveBeenCalledWith(CONV, 7);
    expect(notificationMessagesRead).toHaveBeenCalledWith({ conversationId: CONV, upToSeq: 7 });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'threadStates', CONV] });
    invalidator.dispose();
    vi.useRealTimers();
    useAuthStore.setState({ user: null });
  });

  it('reaction_added: только лента беседы (и состояния трэдов)', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.reaction_added', { conversationId: CONV }));
    flushWindows();
    // Сообщения нет в кэше → локальный патч невозможен → рефеч ЛЕНТЫ без
    // состояний трэдов (реакции их не меняют; чипы в кэше патчит ws-apply).
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('message_pinned: лента + закрепы', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.message_pinned', { conversationId: CONV }));
    flushWindows();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'messages', CONV] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['chat', 'pins', CONV] });
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('conversation_created: список бесед без ленты', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.conversation_created', { memberIds: [] }));
    flushWindows();
    // Список, вкладки, пикеры поиска, сводка непрочитанных и список проектов (#1051, #456).
    const keys = invalidateQueries.mock.calls.map((c) =>
      JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey),
    );
    expect(keys).toContain('["chat","conversations"]');
    expect(keys).toContain('["chat","projects","list"]');
    expect(keys).toHaveLength(5);
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('task.comments_counted (#252): точное значение счётчика без инвалидаций', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('task.comments_counted', { taskId: 't-1', commentsCount: 7 }));
    flushWindows();
    expect(useCommentsLive.getState().exact['t-1']).toBe(7);
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('message_sent в беседе задачи (#252): +1 к живому счётчику один раз', () => {
    vi.useFakeTimers();
    const { client } = fakeQueryClient();
    client.getQueriesData.mockReturnValue([
      [['chat', 'conversations'], { items: [{ id: CONV, task: { id: 't-2' } }], nextCursor: null }],
    ] as never);
    const invalidator = createRealtimeInvalidator(client as never);
    const sent = envelope('chat.message_sent', { conversationId: CONV, messageId: 'm-1', seq: 3 });
    invalidator.handle(sent);
    invalidator.handle(sent);
    expect(useCommentsLive.getState().delta['t-2']).toBe(1);
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('неизвестное событие и событие без беседы — тишина', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.unknown_event', {}));
    invalidator.handle(envelope('chat.reaction_added', {}));
    flushWindows();
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('task.* (#311, #322): деталь и переходы задачи + счётчики/журнал, каждый ключ один раз', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('task.stage_changed', { taskId: 't-1' }));
    invalidator.handle(envelope('task.updated', { taskId: 't-1' }));
    flushWindows();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['tasks', 'detail', 't-1']));
    expect(keys).toContain(JSON.stringify(['tasks', 'transitions', 't-1']));
    // Досок в кэше нет — колонки не рефечатся; стадия сменилась → счётчики.
    expect(keys).not.toContain(JSON.stringify(['tasks', 'kanban']));
    expect(keys).toContain(JSON.stringify(['tasks', 'counters']));
    expect(keys).toContain(JSON.stringify(['tasks', 'stages']));
    expect(keys).toContain(JSON.stringify(['tasks', 'list-pages']));
    expect(new Set(keys).size).toBe(keys.length);
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('task.holders_changed (#438): инвалидирует счётчики, стадии, доски и журнал', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope(TASK_EVENTS.HOLDERS_CHANGED, { taskId: 't-1' }));
    flushWindows();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['tasks', 'counters']));
    expect(keys).toContain(JSON.stringify(['tasks', 'stages']));
    expect(keys).toContain(JSON.stringify(['tasks', 'kanban']));
    expect(keys).toContain(JSON.stringify(['tasks', 'list-pages']));
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('chat.user_state_changed для папки (byProjectNode): обновляет строку папки, дерево папок и Ленту (#1511)', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const nodeKey = ['chat', 'conversations', 'project-node', 'p-1', 'n-1'];
    const nodeData = {
      conversation: { id: CONV, type: 'project_node', project: { id: 'p-1' } },
      node: { id: 'n-1' },
    };
    client.getQueryCache.mockReturnValue({
      findAll: vi.fn().mockReturnValue([{ queryKey: nodeKey, state: { data: nodeData } }]),
    } as never);
    (client.getQueriesData as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (filter: { queryKey?: unknown[] }) =>
        filter?.queryKey?.[1] === 'conversations' ? [[nodeKey, nodeData]] : [],
    );
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope('chat.user_state_changed', { userId: 'u-1', conversationId: CONV }),
    );
    flushWindows();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(nodeKey));
    expect(keys).toContain(JSON.stringify(['chat', 'projects', 'p-1', 'feed']));
    expect(keys).toContain(JSON.stringify(['chat', 'projects', 'p-1', 'nodes-summary']));
    expect(keys).toContain(JSON.stringify(['chat', 'projects', 'p-1', 'space-summary']));
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('company_member_joined обновляет unreadSummary или список при отсутствии в кэше, а обычный system — молчит (#1590)', () => {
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
    flushWindows();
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
    flushWindows();
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys).toContain(JSON.stringify(['chat', 'conversations']));
    invalidator.dispose();
    vi.useRealTimers();
  });
});
