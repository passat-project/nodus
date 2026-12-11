// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { tasksKeys } from '../api/tasks-keys.js';

/**
 * Reconnect (#1049): за обрыв таймер могли поставить на паузу или
 * продолжить с другого устройства — события timer_paused/timer_resumed
 * личные и за время разрыва пропущены. На connect табло перечитывается,
 * не дожидаясь staleTime.
 */

type Handler = (arg?: unknown) => void;
const handlers = new Map<string, Handler>();
const fakeSocket = {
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

const { connectChatSocket, disconnectChatSocket } = await import('./socket-client.js');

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

    // Повторный connect (реконнект после разрыва) сглаживается джиттером до 6 с и перечитывает таймер.
    handlers.get('connect')!();
    vi.advanceTimersByTime(6_500);
    const keys = invalidate.mock.calls.map(
      (call: unknown[]) => (call[0] as { queryKey: unknown }).queryKey,
    );
    expect(keys).toContainEqual(tasksKeys.timer());
  });
});
