import { normalizeIP } from '@fastify/rate-limit';
import type { FastifyRequest } from 'fastify';

import { normalizeRequestPath } from '../openapi/docs-auth.middleware.js';

/** Публичные маршруты аутентификации и одноразовых токенов, ограничиваемые строго по IP. */
const IP_ONLY_PREFIXES = [
  '/api/v1/auth',
  '/api/v1/invitations',
  '/api/v1/password-resets',
] as const;

/** Размер подсети для группировки IPv6 в одном бакете rate-limit (W17-15). */
const IPV6_SUBNET_BITS = 64;

/** Проверяет, относится ли нормализованный путь к маршрутам со строгим IP-бакетом. */
function isIpOnlyPath(path: string): boolean {
  const lower = path.toLowerCase();
  return IP_ONLY_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`));
}

/** Нормализует IP-адрес клиента: разворачивает IPv4-mapped и сводит IPv6 к подсети `/64` (W17-15). */
export function normalizeRateLimitIp(ip: string): string {
  const trimmed = ip.trim();
  const mappedV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  if (mappedV4?.[1]) return mappedV4[1];
  try {
    return normalizeIP(trimmed, IPV6_SUBNET_BITS);
  } catch {
    return trimmed;
  }
}

/**
 * Вычисляет ключ бакета `@fastify/rate-limit` (#1431, W17-15):
 * - маршруты `/api/v1/auth`, `/api/v1/invitations` и `/api/v1/password-resets`
 *   ВСЕГДА ограничиваются по нормализованному IP (проверяются и `routeOptions.url`,
 *   и percent-декодированный `request.url`, чтобы `/api/v1/%61uth/login` не обходил IP-бакет);
 * - для остальных авторизованных маршрутов ключ строится по верифицированному и
 *   не-отозванному `sub` JWT (`user:<sub>`), чтобы 170 сотрудников за одним офисным NAT
 *   не делили общий лимит IP;
 * - анонимные, невалидные или отозванные токены падают в `ip:<normalizedIp>`.
 */
export async function buildRateLimitKey(
  request: Pick<FastifyRequest, 'url' | 'headers' | 'ip'> & { routeOptions?: { url?: string } },
  verifyAccessToken: (token: string) => Promise<{ sub?: string } | null | undefined>,
): Promise<string> {
  const normalizedIp = normalizeRateLimitIp(request.ip);
  const routeUrl = request.routeOptions?.url;
  if (typeof routeUrl === 'string' && isIpOnlyPath(routeUrl)) {
    return `ip:${normalizedIp}`;
  }
  const normalizedUrl = normalizeRequestPath(request.url);
  if (isIpOnlyPath(normalizedUrl)) {
    return `ip:${normalizedIp}`;
  }
  const auth = request.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    try {
      const payload = await verifyAccessToken(auth.slice(7).trim());
      if (payload?.sub) return `user:${payload.sub}`;
    } catch {
      // Невалидный/истёкший/отозванный токен падает в IP-бакет — подделать sub невозможно.
    }
  }
  return `ip:${normalizedIp}`;
}
