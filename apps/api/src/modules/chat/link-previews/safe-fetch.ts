import { type Agent, fetch as undiciFetch } from 'undici';

import {
  disposePinnedAgents,
  sharedPublicPinnedAgent,
  SsrfBlockedError,
} from '../../../core/http/ssrf-fetch.js';
import { assertFetchableUrl } from './link-preview.guards.js';

/**
 * Безопасный внешний фетч превью (#212): использует общий pinned-DNS агент
 * из `core/http/ssrf-fetch.ts` и проверяет каждый редирект-хоп через `assertFetchableUrl`.
 */
export { SsrfBlockedError };

/** Агент-синглтон с закреплённым DNS-резолвом (переиспользуется между задачами). */
export function ssrfGuardedAgent(): Agent {
  return sharedPublicPinnedAgent();
}

/** Максимальное число редиректов, проверяемых на каждом хопе (SEC-12). */
const MAX_SAFE_REDIRECTS = 3;

/** fetch через гвард-агент: на КАЖДОМ запросе и КАЖДОМ редирект-хопе проверяет
 *  схему http/https, порты 80/443, отсутствие учётных данных и литеральных
 *  приватных IP (`assertFetchableUrl`), а DNS-имена пиннит через `core/http/ssrf-fetch`. */
export async function ssrfGuardedFetch(
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input.toString();
  assertFetchableUrl(rawUrl);
  if (init.redirect === 'manual') {
    return (await undiciFetch(rawUrl, {
      ...init,
      dispatcher: ssrfGuardedAgent(),
    } as never)) as never;
  }
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop += 1) {
    const res = (await undiciFetch(current, {
      ...init,
      redirect: 'manual',
      dispatcher: ssrfGuardedAgent(),
    } as never)) as unknown as Response;
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get('location');
    if (!location) return res;
    // Дренируем/закрываем тело 3xx-ответа, чтобы не удерживать сокеты в общем undici-пуле.
    await res.body?.cancel().catch(() => undefined);
    if (hop === MAX_SAFE_REDIRECTS) {
      throw new SsrfBlockedError('too many redirects');
    }
    const nextUrl = new URL(location, current).toString();
    assertFetchableUrl(nextUrl);
    current = nextUrl;
  }
  throw new SsrfBlockedError('too many redirects');
}

export async function disposeSsrfAgent(): Promise<void> {
  await disposePinnedAgents();
}
