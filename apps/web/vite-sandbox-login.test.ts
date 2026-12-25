import { validateHeaderValue, type IncomingMessage, type ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import {
  createSandboxLoginMiddleware,
  isLoopbackRemote,
  loadSandboxUser,
  resolveLoopbackApiOrigin,
  sanitizeSandboxNext,
  sandboxLoginAssets,
} from './vite-sandbox-login.js';

/** Тестовый снимок `e2e-users.json` без реальных секретов. */
const FAKE_USERS_JSON = JSON.stringify({
  nightA: { email: 'night-a@nodus.local', password: 'demo-password-a' },
  nightB: { email: 'night-b@nodus.local', password: 'demo-password-b' },
  admin: { email: 'admin@nodus.by', password: 'demo-password-admin' },
  second: { email: 'second@nodus.by', password: 'demo-password-second' },
});

/** Минимальный мок HTTP-ответа для проверки заголовков, кода и тела middleware. */
function createMockResponse() {
  const headers: Record<string, string | string[]> = {};
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const res = {
    statusCode: 200,
    headers,
    body: null as string | null,
    done,
    setHeader(name: string, value: string | string[]) {
      validateHeaderValue(name, value);
      headers[name] = value;
    },
    end(chunk?: string) {
      res.body = chunk ?? null;
      resolveDone();
    },
  };
  return res;
}

/** Создаёт мок входящего запроса к Vite dev-middleware. */
function createMockRequest(
  url: string,
  options: { method?: string; remoteAddress?: string } = {},
): IncomingMessage {
  return {
    url,
    method: options.method ?? 'GET',
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
  } as unknown as IncomingMessage;
}

/** Распаковывает Vite 8 hook (function | { handler }). */
function hookOf(h: unknown): ((...args: never[]) => unknown) | undefined {
  if (typeof h === 'function') return h as (...args: never[]) => unknown;
  const handler = (h as { handler?: unknown } | null | undefined)?.handler;
  return typeof handler === 'function' ? (handler as (...args: never[]) => unknown) : undefined;
}

describe('vite-sandbox-login: хелперы безопасности (#1886)', () => {
  it('sanitizeSandboxNext пропускает относительные пути, кодирует кириллицу и режет open-redirect / C0', () => {
    expect(sanitizeSandboxNext(null)).toBe('/home');
    expect(sanitizeSandboxNext('/projects?view=list#top')).toBe('/projects?view=list#top');
    expect(sanitizeSandboxNext('/tasks?q=привет')).toBe(
      '/tasks?q=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82',
    );
    expect(sanitizeSandboxNext('//evil.example/steal')).toBe('/home');
    expect(sanitizeSandboxNext('/.//evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/..//evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/a/..//evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/%2e//evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/\t/evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/\x0b/test')).toBe('/home');
    expect(sanitizeSandboxNext('https://evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/\\evil.example')).toBe('/home');
    expect(sanitizeSandboxNext('/home\r\nSet-Cookie: bad=1')).toBe('/home');
  });

  it('resolveLoopbackApiOrigin разрешает только http loopback и режет внешние хосты', () => {
    expect(resolveLoopbackApiOrigin('http://127.0.0.1:3011')).toBe('http://127.0.0.1:3011');
    expect(resolveLoopbackApiOrigin('http://localhost:3011/extra')).toBe('http://localhost:3011');
    expect(resolveLoopbackApiOrigin('https://127.0.0.1:3011')).toBeNull();
    expect(resolveLoopbackApiOrigin('http://nodus.passatproekt.by')).toBeNull();
    expect(resolveLoopbackApiOrigin('not-a-url')).toBeNull();
  });

  it('isLoopbackRemote пропускает только loopback-адреса клиента', () => {
    expect(isLoopbackRemote('127.0.0.1')).toBe(true);
    expect(isLoopbackRemote('::1')).toBe(true);
    expect(isLoopbackRemote('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemote('192.168.1.50')).toBe(false);
    expect(isLoopbackRemote(undefined)).toBe(false);
  });

  it('loadSandboxUser поддерживает allowlist алиасов и отвергает неизвестные и прототипные ключи', () => {
    const read = vi.fn(() => FAKE_USERS_JSON);
    expect(loadSandboxUser('night-a', read)?.email).toBe('night-a@nodus.local');
    expect(loadSandboxUser('nightB', read)?.email).toBe('night-b@nodus.local');
    expect(loadSandboxUser('admin', read)?.email).toBe('admin@nodus.by');
    read.mockClear();
    expect(loadSandboxUser('attacker@evil.com', read)).toBeNull();
    expect(loadSandboxUser('toString', read)).toBeNull();
    expect(loadSandboxUser('constructor', read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('vite-sandbox-login: middleware и активация плагина (#1886)', () => {
  it('не регистрирует middleware без NODUS_SANDBOX_DEV_LOGIN=1 или при NODE_ENV=production', () => {
    const useA = vi.fn();
    hookOf(sandboxLoginAssets('http://127.0.0.1:3011', { env: {} }).configureServer)?.({
      middlewares: { use: useA },
    } as never);
    expect(useA).not.toHaveBeenCalled();

    const useB = vi.fn();
    hookOf(
      sandboxLoginAssets('http://127.0.0.1:3011', {
        env: { NODUS_SANDBOX_DEV_LOGIN: '1', NODE_ENV: 'production' },
      }).configureServer,
    )?.({ middlewares: { use: useB } } as never);
    expect(useB).not.toHaveBeenCalled();

    const useC = vi.fn();
    const plugin = sandboxLoginAssets('http://127.0.0.1:3011', {
      env: { NODUS_SANDBOX_DEV_LOGIN: '1', NODE_ENV: 'development' },
    });
    expect(plugin.apply).toBe('serve');
    hookOf(plugin.configureServer)?.({ middlewares: { use: useC } } as never);
    expect(useC).toHaveBeenCalledTimes(1);
  });

  it('пропускает посторонние пути через next() и режет не-GET, чужой IP, внешний API и неизвестный alias', () => {
    const mw = createSandboxLoginMiddleware('http://127.0.0.1:3011', {
      readUsersFile: () => FAKE_USERS_JSON,
    });

    const next = vi.fn();
    mw(createMockRequest('/projects'), createMockResponse() as unknown as ServerResponse, next);
    expect(next).toHaveBeenCalledTimes(1);

    const methodRes = createMockResponse();
    mw(
      createMockRequest('/__sandbox/login', { method: 'POST' }),
      methodRes as unknown as ServerResponse,
      vi.fn(),
    );
    expect(methodRes.statusCode).toBe(405);

    const ipRes = createMockResponse();
    mw(
      createMockRequest('/__sandbox/login', { remoteAddress: '10.0.0.2' }),
      ipRes as unknown as ServerResponse,
      vi.fn(),
    );
    expect(ipRes.statusCode).toBe(403);

    const externalMw = createSandboxLoginMiddleware('https://nodus.passatproekt.by', {
      readUsersFile: () => FAKE_USERS_JSON,
    });
    const apiRes = createMockResponse();
    externalMw(createMockRequest('/__sandbox/login'), apiRes as unknown as ServerResponse, vi.fn());
    expect(apiRes.statusCode).toBe(403);

    const aliasRes = createMockResponse();
    mw(
      createMockRequest('/__sandbox/login?as=unknown'),
      aliasRes as unknown as ServerResponse,
      vi.fn(),
    );
    expect(aliasRes.statusCode).toBe(400);
  });

  it('при успешном ответе API прокидывает Set-Cookie и редиректит 302 на безопасный next', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ accessToken: 'tok' }), {
        status: 200,
        headers: { 'set-cookie': 'nodus_refresh=abc; Path=/api/v1/auth; HttpOnly; SameSite=Lax' },
      }),
    );
    const mw = createSandboxLoginMiddleware('http://127.0.0.1:3011', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      readUsersFile: () => FAKE_USERS_JSON,
    });

    const res = createMockResponse();
    mw(
      createMockRequest(
        '/__sandbox/login?as=night-b&next=%2Ftasks%3Fq%3D%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82',
      ),
      res as unknown as ServerResponse,
      vi.fn(),
    );
    await res.done;

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3011/api/v1/auth/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'night-b@nodus.local', password: 'demo-password-b' }),
      }),
    );
    expect(res.statusCode).toBe(302);
    expect(res.headers.Location).toBe('/tasks?q=%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82');
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['Set-Cookie']).toEqual([
      'nodus_refresh=abc; Path=/api/v1/auth; HttpOnly; SameSite=Lax',
    ]);
  });

  it('отдаёт 502 при ошибке API, отсутствии cookie или сетевом сбое', async () => {
    const failStatusMw = createSandboxLoginMiddleware('http://127.0.0.1:3011', {
      fetchImpl: vi
        .fn()
        .mockResolvedValue(new Response('', { status: 401 })) as unknown as typeof fetch,
      readUsersFile: () => FAKE_USERS_JSON,
    });
    const res1 = createMockResponse();
    failStatusMw(createMockRequest('/__sandbox/login'), res1 as unknown as ServerResponse, vi.fn());
    await res1.done;
    expect(res1.statusCode).toBe(502);

    const noCookieMw = createSandboxLoginMiddleware('http://127.0.0.1:3011', {
      fetchImpl: vi
        .fn()
        .mockResolvedValue(new Response('{}', { status: 200 })) as unknown as typeof fetch,
      readUsersFile: () => FAKE_USERS_JSON,
    });
    const res2 = createMockResponse();
    noCookieMw(createMockRequest('/__sandbox/login'), res2 as unknown as ServerResponse, vi.fn());
    await res2.done;
    expect(res2.statusCode).toBe(502);

    const netErrMw = createSandboxLoginMiddleware('http://127.0.0.1:3011', {
      fetchImpl: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch,
      readUsersFile: () => FAKE_USERS_JSON,
    });
    const res3 = createMockResponse();
    netErrMw(createMockRequest('/__sandbox/login'), res3 as unknown as ServerResponse, vi.fn());
    await res3.done;
    expect(res3.statusCode).toBe(502);
  });
});
