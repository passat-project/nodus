// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { absencesKeys } from '../absences/absences-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { chatKeys } from '../chat/chat-keys.js';

/**
 * Reconnect (#1049): за обрыв таймер могли поставить на паузу или
 * продолжить с другого устройства — события timer_paused/timer_resumed
 * личные и за время разрыва пропущены. На connect табло перечитывается,
 * не дожидаясь staleTime.
 */

type Handler = (arg?: unknown) => void;
const handlers = new Map<string, Handler>();
const fakeSocket = {
  connected: false,
  on: vi.fn((event: string, fn: Handler) => handlers.set(event, fn)),
  connect: vi.fn(),
  disconnect: vi.fn(),
  emit: vi.fn(),
  io: { opts: {}, engine: { transport: { name: 'websocket' }, once: vi.fn() } },
};
vi.mock('socket.io-client', () => ({ io: () => fakeSocket }));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => false }));
vi.mock('../auth-store.js', () => ({
  useAuthStore: { getState: () => ({ status: 'authenticated', accessToken: 't' }) },
}));

const { connectChatSocket, disconnectChatSocket, joinConversation } =
  await import('./socket-client.js');

describe('socket-client: reconnect инвалидирует таймер (#1049)', () => {
  let client: QueryClient;
  let invalidate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    handlers.clear();
    vi.clearAllMocks();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    invalidate = vi.spyOn(client, 'invalidateQueries');
    connectChatSocket(client);
  });

  afterEach(() => {
    disconnectChatSocket();
    invalidate.mockRestore();
    vi.useRealTimers();
  });

  it('на reconnect после обрыва перечитывается tasksKeys.timer() с джиттером (PERF-14)', () => {
    // Первый connect при старте SPA не устраивает шторм рефечей.
    handlers.get('connect')!();
    vi.advanceTimersByTime(6_500);
    expect(invalidate).not.toHaveBeenCalled();

    // Повторный connect (реконнект после разрыва) сглаживается джиттером до 6 с
    // и перечитывает активные кэши задач (без шторма неактивных) и таймер.
    handlers.get('connect')!();
    vi.advanceTimersByTime(6_500);
    const keys = invalidate.mock.calls.map(
      (call: unknown[]) => (call[0] as { queryKey: unknown }).queryKey,
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.timer(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.counters(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.stages(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.listPages(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.kanbanAll(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.detailsAll(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.transitionsAll(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.actionsAll(),
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: tasksKeys.historyAll(),
      refetchType: 'active',
    });
    expect(keys).toContainEqual(absencesKeys.current());
    expect(keys).toContainEqual(absencesKeys.windows());
    expect(keys).toContainEqual(absencesKeys.counters());
    expect(keys).toContainEqual(absencesKeys.requestsRoot());
    expect(keys).toContainEqual(absencesKeys.settings());
  });

  it('событие window online перечитывает открытую беседу, проекты и календарь с джиттером и переподключает сокет', () => {
    joinConversation('conv-1');
    fakeSocket.connected = false;
    window.dispatchEvent(new Event('online'));
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    // До срабатывания джиттера залпа инвалидаций нет.
    expect(invalidate).not.toHaveBeenCalled();

    vi.advanceTimersByTime(6_500);
    const keys = invalidate.mock.calls.map(
      (call: unknown[]) => (call[0] as { queryKey: unknown }).queryKey,
    );
    expect(keys).toContainEqual(chatKeys.messages('conv-1'));
    expect(keys).toContainEqual(chatKeys.threadStates('conv-1'));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: projectsKeys.all,
      refetchType: 'active',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: calendarKeys.all,
      refetchType: 'active',
    });

    // После disconnect слушатель снимается (без утечек).
    disconnectChatSocket();
    invalidate.mockClear();
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(6_500);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('после offline → online принудительно перезапускает half-open сокет (`connected === true`, #1622)', () => {
    joinConversation('conv-1');
    fakeSocket.connected = true;
    fakeSocket.disconnect.mockClear();
    fakeSocket.connect.mockClear();

    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(6_500);

    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.messages('conv-1') });
  });

  it('online + быстрый WS reconnect схлопываются в одну волну инвалидации без двойного залпа', () => {
    joinConversation('conv-1');
    // Первый connect помечает сокет как ранее подключённый.
    handlers.get('connect')!();
    vi.advanceTimersByTime(6_500);
    invalidate.mockClear();

    window.dispatchEvent(new Event('online'));
    handlers.get('connect')!();
    vi.advanceTimersByTime(6_500);

    const projectCalls = invalidate.mock.calls.filter(
      (call: unknown[]) =>
        JSON.stringify((call[0] as { queryKey: unknown }).queryKey) ===
        JSON.stringify(projectsKeys.all),
    );
    expect(projectCalls).toHaveLength(1);
  });
});
