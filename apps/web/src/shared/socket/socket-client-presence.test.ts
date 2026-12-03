// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { REALTIME_EVENTS } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetAttentionForTests } from '../attention/attention-store.js';
import { usePresenceStore } from './presence-store.js';

/**
 * Интеграция socket-client ↔ presence-store ↔ presence-reporter (#772):
 * snapshot и updated сохраняют реальные статусы (online/away/offline), а
 * connect/disconnect управляют отправкой presence.activity.
 */

const handlers = new Map<string, (...args: unknown[]) => void>();
const fakeSocket = {
  connected: true,
  on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
    handlers.set(event, cb);
  }),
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

describe('socket-client: presence snapshot/updated/activity (#772)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    fakeSocket.connected = true;
    resetAttentionForTests({
      visible: true,
      focused: true,
      shellVisible: true,
      lastInputAt: Date.now(),
    });
    usePresenceStore.getState().reset();
    connectChatSocket(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  });

  afterEach(() => {
    disconnectChatSocket();
    resetAttentionForTests();
  });

  it('на connect шлёт presence.activity, а snapshot/updated сохраняют online и away', () => {
    handlers.get('connect')?.();
    expect(fakeSocket.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_ACTIVITY, {
      active: true,
    });

    handlers.get(REALTIME_EVENTS.PRESENCE_SNAPSHOT)?.({
      entries: [
        { user: { id: 'u1' }, status: 'online' },
        { user: { id: 'u2' }, status: 'away' },
        { user: { id: 'u3' }, status: 'broken-status' },
      ],
    });
    expect(usePresenceStore.getState().statuses).toEqual({
      u1: 'online',
      u2: 'away',
    });

    handlers.get(REALTIME_EVENTS.PRESENCE_UPDATED)?.({
      user: { id: 'u1' },
      status: 'away',
    });
    expect(usePresenceStore.getState().statuses.u1).toBe('away');

    // Невалидный статус в presence.updated игнорируется.
    handlers.get(REALTIME_EVENTS.PRESENCE_UPDATED)?.({
      user: { id: 'u1' },
      status: 'unknown',
    });
    expect(usePresenceStore.getState().statuses.u1).toBe('away');

    handlers.get(REALTIME_EVENTS.PRESENCE_UPDATED)?.({
      user: { id: 'u1' },
      status: 'offline',
    });
    expect(usePresenceStore.getState().statuses.u1).toBeUndefined();

    // disconnect корректно останавливает репортер без ошибок.
    fakeSocket.connected = false;
    handlers.get('disconnect')?.('transport close');
  });
});
