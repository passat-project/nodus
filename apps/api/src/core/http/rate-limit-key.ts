import type { FastifyRequest } from 'fastify';

/** Публичные маршруты аутентификации и одноразовых токенов, ограничиваемые строго по IP. */
const IP_ONLY_PREFIXES = [
  '/api/v1/auth',
  '/api/v1/invitations',
  '/api/v1/password-resets',
] as const;

/**
 * Вычисляет ключ бакета `@fastify/rate-limit` (#1431):
 * - маршруты `/api/v1/auth`, `/api/v1/invitations` и `/api/v1/password-resets`
 *   ВСЕГДА ограничиваются по IP, чтобы неистёкший/отозванный JWT не позволял
 *   множить попытки на публичных эндпоинтах аутентификации и одноразовых ссылок;
 * - для остальных авторизованных маршрутов ключ строится по верифицированному `sub` JWT
 *   (`user:<sub>`), чтобы 170 сотрудников за одним офисным NAT не делили общий лимит IP;
 * - анонимные или невалидные токены падают в `ip:<ip>`.
 */
export async function buildRateLimitKey(
  request: Pick<FastifyRequest, 'url' | 'headers' | 'ip'>,
  verifyAccessToken: (token: string) => Promise<{ sub?: string } | null | undefined>,
): Promise<string> {
  const path = request.url.split('?', 1)[0] ?? '';
  if (IP_ONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return `ip:${request.ip}`;
  }
  const auth = request.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    try {
      const payload = await verifyAccessToken(auth.slice(7).trim());
      if (payload?.sub) return `user:${payload.sub}`;
    } catch {
      // Невалидный/истёкший токен падает в IP-бакет — подделать sub невозможно.
    }
  }
  return `ip:${request.ip}`;
}
