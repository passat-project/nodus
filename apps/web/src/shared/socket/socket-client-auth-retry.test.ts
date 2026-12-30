// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { absencesKeys } from '../absences/absences-keys.js';

/**
 * Хендшейк отвергнут (access истёк) → refresh (ревью #317): удачный —
 * немедленный повтор; неудачный при живой сессии (сеть/5xx/429) — только
 * с экспонентой, иначе петля «хендшейк → refresh» выжигает лимит офиса.
 */

type Handler = (arg?: unknown) => void;
const handlers = new Map<string, Handler>();
const fakeSocket = {
  on: vi.fn((event: string, fn: Handler) => handlers.set(event, fn)),
  connect: vi.fn(),
  disconnect: vi.fn(),
  removeAllListeners: vi.fn(),
  emit: vi.fn(),
  connected: false,
  io: { opts: {}, engine: { transport: { name: 'websocket' }, once: vi.fn() } },
};
let lastAuthCb: ((cb: (data: { token: string | null }) => void) => void) | undefined;
vi.mock('socket.io-client', () => ({
  io: (opts?: { auth?: (cb: (data: { token: string | null }) => void) => void }) => {
    lastAuthCb = opts?.auth;
    return fakeSocket;
  },
}));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => false }));

const storeListeners = new Set<(state: typeof auth, prev: typeof auth) => void>();
const auth: {
  status: string;
  accessToken: string;
  user?: { id: string } | null;
  tryRefresh: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  refreshMe: ReturnType<typeof vi.fn<() => Promise<void>>>;
  forceLogout: ReturnType<typeof vi.fn<() => void>>;
} = {
  status: 'authenticated',
  accessToken: 't',
  user: { id: 'user-a' },
  tryRefresh: vi.fn<() => Promise<boolean>>(),
  refreshMe: vi.fn<() => Promise<void>>(async () => undefined),
  forceLogout: vi.fn<() => void>(),
};
function emitAuthTokenUpdate(nextToken: string): void {
  const prev = { ...auth };
  auth.accessToken = nextToken;
  for (const listener of storeListeners) listener({ ...auth }, prev);
}
vi.mock('../auth-store.js', () => ({
  useAuthStore: {
    getState: () => auth,
    subscribe: (fn: (state: typeof auth, prev: typeof auth) => void) => {
      storeListeners.add(fn);
      return () => storeListeners.delete(fn);
    },
  },
}));

const { resetSessionState } = await import('../session-reset.js');
const { connectChatSocket, disconnectChatSocket, getChatSocket, joinConversation } =
  await import('./socket-client.js');

async function rejectHandshake(): Promise<void> {
  handlers.get('connect_error')!(new Error('unauthorized'));
  await vi.waitFor(() => expect(auth.tryRefresh).toHaveBeenCalled());
  await Promise.resolve();
  await Promise.resolve();
}

describe('socket-client: повтор хендшейка после refresh', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Фиксируем random=0.5 (множитель джиттера 1.0), чтобы таймеры были детерминированы (#1431).
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    handlers.clear();
    vi.clearAllMocks();
    auth.status = 'authenticated';
    auth.accessToken = 't';
    auth.user = { id: 'user-a' };
    auth.refreshMe.mockResolvedValue(undefined);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    connectChatSocket(queryClient);
    lastAuthCb?.(() => undefined);
  });

  afterEach(() => {
    disconnectChatSocket();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('refresh удался → немедленный connect', async () => {
    auth.tryRefresh.mockResolvedValue(true);
    await rejectHandshake();
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('refresh не удался, сессия жива (503) → connect не синхронно, а через бэкофф', async () => {
    auth.tryRefresh.mockResolvedValue(false);
    await rejectHandshake();
    expect(fakeSocket.connect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('сессия мертва (anonymous) → повтора нет вовсе', async () => {
    auth.tryRefresh.mockImplementation(async () => {
      auth.status = 'anonymous';
      return false;
    });
    await rejectHandshake();
    vi.advanceTimersByTime(60_000);
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('gateway не смог проверить учётку (unavailable, #320) → без refresh, повтор с экспонентой', async () => {
    handlers.get('connect_error')!(new Error('unavailable'));
    expect(auth.tryRefresh).not.toHaveBeenCalled();
    expect(fakeSocket.connect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    // Второй отказ подряд — пауза удваивается.
    handlers.get('connect_error')!(new Error('unavailable'));
    vi.advanceTimersByTime(1_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(2);
  });

  it('auth:reauth (role_access_changed) вызывает refreshMe и точечно инвалидирует роли, профили и отсутствия (#1639, W9-21)', async () => {
    auth.tryRefresh.mockResolvedValue(true);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    handlers.get('auth:reauth')!({ reason: 'role_access_changed' });
    handlers.get('disconnect')!('io server disconnect');
    vi.advanceTimersByTime(4_000);

    await vi.waitFor(() => expect(auth.refreshMe).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['directory', 'user'] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['roles'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: absencesKeys.scope() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: absencesKeys.current() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: absencesKeys.counters() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: absencesKeys.requestsRoot() });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: absencesKeys.windows() });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['directory'] });
  });

  it('auth:reauth (password_changed) переподключается без refreshMe и без инвалидации справочника (#1639)', async () => {
    auth.tryRefresh.mockResolvedValue(true);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    handlers.get('auth:reauth')!({ reason: 'password_changed' });
    handlers.get('disconnect')!('io server disconnect');
    vi.advanceTimersByTime(4_000);

    await vi.waitFor(() => expect(fakeSocket.connect).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(auth.refreshMe).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('auth:revoked: локальный принудительный выход без refresh и переподключения', async () => {
    handlers.get('auth:revoked')!({ reason: 'user_deactivated' });
    expect(auth.forceLogout).toHaveBeenCalledTimes(1);
    expect(auth.tryRefresh).not.toHaveBeenCalled();
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('W1-01: resetSessionState разрывает сокет, а смена userId принудительно пересоздаёт соединение', () => {
    expect(getChatSocket()).not.toBeNull();
    resetSessionState('user-a');
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(getChatSocket()).toBeNull();

    // Повторное подключение под A, затем смена userId на B → старый сокет закрыт, открыт новый.
    connectChatSocket(queryClient);
    fakeSocket.disconnect.mockClear();
    auth.user = { id: 'user-b' };
    connectChatSocket(queryClient);
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(getChatSocket()).not.toBeNull();
  });

  it('W1-03: повторный unauthorized подряд после удачного refresh уходит в backoff, не крутит мгновенный цикл', async () => {
    auth.tryRefresh.mockResolvedValue(true);
    // 1-й unauthorized → немедленный connect.
    await rejectHandshake();
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);

    // 2-й unauthorized подряд (даже если subscribe видит смену accessToken внутри tryRefresh!) → уходит в backoff.
    auth.tryRefresh.mockImplementation(async () => {
      emitAuthTokenUpdate(`t-${Math.random()}`);
      return true;
    });
    await rejectHandshake();
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(2);
  });

  it('W1-03: в half-open cooldown после 8 unavailable пробует tryRefresh при unauthorized', async () => {
    for (let i = 0; i < 8; i += 1) {
      handlers.get('connect_error')!(new Error('unavailable'));
      vi.advanceTimersByTime(35_000);
    }
    fakeSocket.connect.mockClear();
    auth.tryRefresh.mockImplementationOnce(async () => {
      emitAuthTokenUpdate('fresh-after-outage');
      return true;
    });
    handlers.get('connect_error')!(new Error('unauthorized'));
    await vi.waitFor(() => expect(auth.tryRefresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(fakeSocket.connect).toHaveBeenCalledTimes(1));
  });

  it('W1-03: после 8 подряд unavailable уходит в half-open cooldown (90 с), не умирает навсегда', () => {
    for (let i = 0; i < 8; i += 1) {
      handlers.get('connect_error')!(new Error('unavailable'));
      vi.advanceTimersByTime(35_000);
    }
    const beforeCooldown = fakeSocket.connect.mock.calls.length;
    handlers.get('connect_error')!(new Error('unavailable'));
    vi.advanceTimersByTime(35_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(beforeCooldown);
    vi.advanceTimersByTime(60_000);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(beforeCooldown + 1);
  });

  it('W1-12: emitJoin при rate_limited планирует повторный conv:join с backoff', () => {
    fakeSocket.connected = true;
    let calls = 0;
    fakeSocket.emit.mockImplementation(
      (event: string, _payload: unknown, ack?: (res: { ok?: boolean; error?: string }) => void) => {
        if (event !== 'conv:join') return;
        calls += 1;
        ack?.(calls === 1 ? { ok: false, error: 'rate_limited' } : { ok: true });
      },
    );
    joinConversation('conv-1');
    expect(calls).toBe(1);
    vi.advanceTimersByTime(250);
    expect(calls).toBe(2);
    fakeSocket.connected = false;
  });

  it('auth:reauth с причиной email_changed (#2043) выдерживает REAUTH_JITTER_MIN_MS до переподключения', async () => {
    // Фиксируем random() = 0: без ветки email_changed задержка стала бы 0 мс, с ней — ровно REAUTH_JITTER_MIN_MS (1000 мс).
    vi.spyOn(Math, 'random').mockReturnValue(0);
    auth.tryRefresh.mockResolvedValueOnce(true);
    handlers.get('auth:reauth')!({ reason: 'email_changed' });
    handlers.get('disconnect')!('io server disconnect');

    // До истечения 1000 мс переподключение не запускается.
    vi.advanceTimersByTime(999);
    expect(auth.tryRefresh).not.toHaveBeenCalled();
    expect(fakeSocket.connect).not.toHaveBeenCalled();

    // Ровно на 1000 мс запускаются refresh и повторное подключение.
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(auth.tryRefresh).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(fakeSocket.connect).toHaveBeenCalledTimes(1));
  });
});
