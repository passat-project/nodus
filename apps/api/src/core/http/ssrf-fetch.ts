import dns from 'node:dns/promises';
import { isIP } from 'node:net';

import { Agent, fetch as undiciFetch } from 'undici';

import { isLinkLocalOrZeroIpAddress, isPrivateIpAddress } from './ip-ranges.js';

/**
 * Ошибка блокировки исходящего сетевого запроса при нарушении политики адресации.
 * Переиспользуется в превью ссылок, MCP-клиенте и провайдерах моделей.
 */
export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  addresses: { address: string; family: number }[],
) => void;

/** Опции резолва и фильтрации адресов для pinned-DNS агента. */
export interface PinnedLookupOptions {
  /** Разрешать приватные/loopback IP (но никогда link-local/0.0.0.0) для явно разрешённых хостов. */
  allowPrivate?: boolean;
}

/**
 * Создаёт кастомную функцию `lookup` для `undici.Agent`:
 * резолвит адреса, проверяет ВСЕ A/AAAA против политики приватных диапазонов
 * и возвращает проверенный IP, закрепляя соединение за ним.
 */
export function createPinnedLookup(options: PinnedLookupOptions = {}) {
  const allowPrivate = options.allowPrivate === true;

  return async function pinnedLookup(
    hostname: string,
    lookupOptions: { family?: number },
    callback: LookupCallback,
  ): Promise<void> {
    try {
      const normalized = hostname.trim().replace(/^\[|\]$/g, '');
      const ipFamily = isIP(normalized);
      if (ipFamily !== 0) {
        if (isDisallowedIp(normalized, allowPrivate)) {
          callback(new SsrfBlockedError(`blocked address ${normalized}`), []);
          return;
        }
        callback(null, [{ address: normalized, family: ipFamily }]);
        return;
      }

      if (allowPrivate) {
        // Для разрешённых локальных хостов (localhost, контейнеры из allowlist)
        // используем системный резолвер, но всё равно отсекаем link-local/0.0.0.0.
        const resolved = await dns.lookup(normalized, { all: true });
        if (resolved.length === 0) {
          callback(Object.assign(new Error(`ENOTFOUND ${normalized}`), { code: 'ENOTFOUND' }), []);
          return;
        }
        if (resolved.some((item) => isLinkLocalOrZeroIpAddress(item.address))) {
          callback(new SsrfBlockedError(`link-local dns record ${normalized}`), []);
          return;
        }
        callback(null, [resolved[0]!]);
        return;
      }

      const families = lookupOptions.family === 6 ? [6] : lookupOptions.family === 4 ? [4] : [4, 6];
      const settled = await Promise.allSettled(
        families.map(async (family) => {
          const list =
            family === 4 ? await dns.resolve4(normalized) : await dns.resolve6(normalized);
          return list.map((address) => ({ address, family }));
        }),
      );
      const results: { address: string; family: number }[] = [];
      for (const item of settled) {
        if (item.status === 'fulfilled') results.push(...item.value);
      }
      if (results.length === 0) {
        callback(Object.assign(new Error(`ENOTFOUND ${normalized}`), { code: 'ENOTFOUND' }), []);
        return;
      }
      const safe = results.filter((r) => !isPrivateIpAddress(r.address));
      if (safe.length === 0 || safe.length !== results.length) {
        callback(new SsrfBlockedError(`private dns record ${normalized}`), []);
        return;
      }
      callback(null, [safe[0]!]);
    } catch (error) {
      callback(error as NodeJS.ErrnoException, []);
    }
  };
}

/** Проверяет IP на соответствие политике (link-local и 0.0.0.0 запрещены всегда). */
function isDisallowedIp(address: string, allowPrivate: boolean): boolean {
  if (isLinkLocalOrZeroIpAddress(address)) return true;
  if (allowPrivate) return false;
  return isPrivateIpAddress(address);
}

/** Создаёт undici-агент с закреплённым DNS-резолвом. */
export function createPinnedAgent(options: PinnedLookupOptions = {}): Agent {
  return new Agent({
    connect: { lookup: createPinnedLookup(options) as never },
  });
}

let sharedPublicAgent: Agent | null = null;
let sharedAllowPrivateAgent: Agent | null = null;

/** Общий публичный pinned-DNS агент (блокирует все приватные диапазоны). */
export function sharedPublicPinnedAgent(): Agent {
  sharedPublicAgent ??= createPinnedAgent({ allowPrivate: false });
  return sharedPublicAgent;
}

/** Общий локальный pinned-DNS агент (для хостов из явного allowlist; блокирует link-local). */
export function sharedLocalPinnedAgent(): Agent {
  sharedAllowPrivateAgent ??= createPinnedAgent({ allowPrivate: true });
  return sharedAllowPrivateAgent;
}

/** Выполняет HTTP-запрос через `undici.fetch` с закреплённым DNS-агентом.
 *  До вызова `undici` проверяет IP-литералы (Node `net.connect` не вызывает кастомный `lookup`
 *  для IP-литералов) и запрещает автоматические редиректы по умолчанию. */
export async function pinnedFetch(
  input: string | URL,
  init: RequestInit = {},
  options: PinnedLookupOptions = {},
): Promise<Response> {
  const url = typeof input === 'string' ? new URL(input) : input;
  const host = url.hostname.trim().replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0 && isDisallowedIp(host, options.allowPrivate === true)) {
    throw new SsrfBlockedError(`blocked address ${host}`);
  }
  const dispatcher = options.allowPrivate ? sharedLocalPinnedAgent() : sharedPublicPinnedAgent();
  return (await undiciFetch(url, {
    ...init,
    redirect: init.redirect ?? 'error',
    dispatcher,
  } as never)) as unknown as Response;
}

/** Освобождает общие пулы соединений при остановке процесса или в тестах. */
export async function disposePinnedAgents(): Promise<void> {
  await Promise.all([sharedPublicAgent?.close(), sharedAllowPrivateAgent?.close()]);
  sharedPublicAgent = null;
  sharedAllowPrivateAgent = null;
}
