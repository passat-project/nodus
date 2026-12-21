// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from './api-client.js';
import { useAuthStore } from './auth-store.js';
import {
  broadcastAuthTabMessage,
  resetAuthTabSyncChannel,
  runWithRefreshLock,
  subscribeAuthTabSync,
  type AuthTabMessage,
} from './auth-tab-sync.js';

/** Unit-тесты кросс-вкладочной координации auth (W1-06). */
describe('auth-tab-sync (W1-06)', () => {
  afterEach(() => {
    resetAuthTabSyncChannel();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('runWithRefreshLock использует navigator.locks при наличии и fallback без него', async () => {
    const request = vi.fn(async (_name: string, cb: () => Promise<string>) => cb());
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: { request },
    });

    await expect(runWithRefreshLock(async () => 'ok')).resolves.toBe('ok');
    expect(request).toHaveBeenCalledWith('nodus-auth-refresh', expect.any(Function));

    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async () => {
          throw new DOMException('Blocked in restricted context', 'SecurityError');
        }),
      },
    });
    await expect(runWithRefreshLock(async () => 'security-fallback')).resolves.toBe(
      'security-fallback',
    );

    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: undefined,
    });
    await expect(runWithRefreshLock(async () => 'fallback')).resolves.toBe('fallback');
  });

  it('subscribeAuthTabSync и broadcastAuthTabMessage доставляют сообщения через BroadcastChannel', () => {
    let capturedOnMessage: ((event: MessageEvent<unknown>) => void) | null = null;
    const postMessage = vi.fn((data: unknown) => {
      capturedOnMessage?.({ data } as MessageEvent<unknown>);
    });

    class FakeBroadcastChannel {
      set onmessage(fn: ((event: MessageEvent<unknown>) => void) | null) {
        capturedOnMessage = fn;
      }
      postMessage = postMessage;
      close = vi.fn();
    }
    resetAuthTabSyncChannel();
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

    const received: AuthTabMessage[] = [];
    const unsubscribe = subscribeAuthTabSync((msg) => received.push(msg));

    broadcastAuthTabMessage({ type: 'refreshed', userId: 'u1', accessToken: 'jwt-2' });
    broadcastAuthTabMessage({ type: 'logout', userId: 'u1' });

    expect(received).toEqual([
      { type: 'refreshed', userId: 'u1', accessToken: 'jwt-2' },
      { type: 'logout', userId: 'u1' },
    ]);
    unsubscribe();
    vi.unstubAllGlobals();
  });

  it('api-client W1-06: повтор после 401 без лишнего /auth/refresh, если токен уже обновился', async () => {
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'old',
      user: { id: 'A' } as never,
    });
    let calls = 0;
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async (input) => {
        if (String(input).endsWith('/auth/refresh')) throw new Error('unexpected refresh');
        calls += 1;
        if (calls === 1) {
          useAuthStore.setState({ accessToken: 'already-fresh' });
          return new Response(JSON.stringify({ code: 'UNAUTHENTICATED' }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: 42 }), { status: 200 });
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/tasks')).resolves.toEqual({ ok: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>).authorization).toBe(
      'Bearer already-fresh',
    );
    vi.unstubAllGlobals();
  });
});
