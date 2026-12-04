import { Agent, fetch as undiciFetch } from 'undici';
import dns from 'node:dns/promises';

import { assertFetchableUrl, SsrfBlockedError } from './link-preview.guards.js';
import { isPrivateIpAddress } from './ip-ranges.js';

/**
 * Безопасный внешний фетч превью (#212, security-ревью): КАЖДОЕ соединение
 * (включая редирект-хопы) идёт через undici-агент с pinned-DNS lookup —
 * адреса резолвятся ЗДЕСЬ, ВСЕ A/AAAA проверяются против приватных
 * диапазонов, коннект пиннится на проверенный IP (закрыт и hostname-alias
 * «домен → приватный IP», и TOCTOU между проверкой и коннектом, и
 * редиректы og:image на внутренние адреса). Один слой для linkpeek
 * (опция fetch) и og:image-скачивания. Ошибка блока — SsrfBlockedError
 * (общий с гвардами адреса, link-preview.guards).
 */

export { SsrfBlockedError };

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  addresses: { address: string; family: number }[],
) => void;

/** Pinned-DNS lookup: резолв → проверка всех адресов → отдаём ПРОВЕРЕННЫЙ
 *  адрес (коннект идёт к нему, а не к повторному резолву хоста). */
async function guardedLookup(
  hostname: string,
  options: { family?: number },
  callback: LookupCallback,
): Promise<void> {
  try {
    // Литеральный IP: проверяем напрямую (dns.lookup вернул бы как есть).
    if (/^[0-9.]+$/.test(hostname) || hostname.includes(':')) {
      if (isPrivateIpAddress(hostname)) {
        callback(new SsrfBlockedError(`private address ${hostname}`), []);
        return;
      }
      callback(null, [{ address: hostname, family: hostname.includes(':') ? 6 : 4 }]);
      return;
    }
    const families = options.family === 6 ? [6] : options.family === 4 ? [4] : [4, 6];
    const results: { address: string; family: number }[] = [];
    for (const family of families) {
      try {
        const list = family === 4 ? await dns.resolve4(hostname) : await dns.resolve6(hostname);
        results.push(...list.map((address) => ({ address, family })));
      } catch {
        /* записи этого семейства нет — норм */
      }
    }
    if (results.length === 0) {
      callback(Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), []);
      return;
    }
    // ЛЮБОЙ приватный из всех A/AAAA — блок (спека: «любой приватный»).
    const safe = results.filter((r) => !isPrivateIpAddress(r.address));
    if (safe.length === 0 || safe.length !== results.length) {
      callback(new SsrfBlockedError(`private dns record ${hostname}`), []);
      return;
    }
    callback(null, [safe[0]!]);
  } catch (error) {
    callback(error as NodeJS.ErrnoException, []);
  }
}

let sharedAgent: Agent | null = null;

/** Агент-синглтон (переиспользуется между задачами). */
export function ssrfGuardedAgent(): Agent {
  sharedAgent ??= new Agent({
    connect: { lookup: guardedLookup as never },
  });
  return sharedAgent;
}

/** Максимальное число редиректов, проверяемых на каждом хопе (SEC-12). */
const MAX_SAFE_REDIRECTS = 3;

/** fetch через гвард-агент: на КАЖДОМ запросе и КАЖДОМ редирект-хопе проверяет
 *  схему http/https, порты 80/443, отсутствие учётных данных и литеральных
 *  приватных IP (`assertFetchableUrl`), а DNS-имена пиннит через `guardedLookup`
 *  (SEC-12: закрывает обход портов на редиректах внутри linkpeek). */
export async function ssrfGuardedFetch(
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input.toString();
  assertFetchableUrl(rawUrl);
  // Если вызывающий сам управляет редиректами (`redirect: 'manual'`), проверяем
  // текущий хоп и возвращаем ответ (следующий хоп снова пройдёт assertFetchableUrl).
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
  await sharedAgent?.close();
  sharedAgent = null;
}
