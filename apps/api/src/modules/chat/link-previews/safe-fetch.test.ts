import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('undici', () => ({
  Agent: class MockAgent {
    close = vi.fn(async () => undefined);
  },
  fetch: fetchMock,
}));

import { disposeSsrfAgent, SsrfBlockedError, ssrfGuardedFetch } from './safe-fetch.js';

/** Создаёт минимальный HTTP-ответ для проверки цепочки редиректов SEC-12. */
function fakeResponse(status: number, location?: string): Response {
  const headers = new Headers();
  if (location) headers.set('location', location);
  return { status, headers } as unknown as Response;
}

describe('ssrfGuardedFetch (SEC-12)', () => {
  beforeEach(async () => {
    fetchMock.mockReset();
    await disposeSsrfAgent();
  });

  it('проходит безопасный 302 редирект на публичный HTTPS и возвращает итоговый ответ', async () => {
    fetchMock
      .mockResolvedValueOnce(fakeResponse(302, 'https://example.org/final'))
      .mockResolvedValueOnce(fakeResponse(200));

    const res = await ssrfGuardedFetch('https://example.com/start');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('блокирует редирект на нестандартный порт и на приватный IP', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse(302, 'http://example.com:8080/internal'));
    await expect(ssrfGuardedFetch('https://example.com/start')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );

    fetchMock.mockResolvedValueOnce(fakeResponse(301, 'http://127.0.0.1/admin'));
    await expect(ssrfGuardedFetch('https://example.com/start')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it('обрывает цепочку при превышении MAX_SAFE_REDIRECTS и пропускает manual-режим без автообхода', async () => {
    fetchMock.mockResolvedValue(fakeResponse(302, 'https://example.org/loop'));
    await expect(ssrfGuardedFetch('https://example.com/start')).rejects.toThrow(
      /too many redirects/i,
    );

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(fakeResponse(302, 'https://example.org/next'));
    const manual = await ssrfGuardedFetch('https://example.com/start', { redirect: 'manual' });
    expect(manual.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
