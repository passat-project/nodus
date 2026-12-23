import { decodePathSegments } from '../openapi/docs-auth.middleware.js';

/**
 * Маскирование одноразовых токенов в путях логов и аудита (#101, #1486, #1706 W17-27, O6):
 * ссылки приглашения/сброса несут сырой токен в URL. Перед сопоставлением извлекаем
 * pathname (в т.ч. из absolute-form), декодируем percent-encoding посегментно, сжимаем
 * повторяющиеся слэши и регистронезависимо заменяем сегмент после `/invitations/` и
 * `/password-resets/` на `[redacted]`, кроме статического маршрута `/password-resets/request`.
 *
 * Идемпотентно: повторная маскировка уже скрытого пути ничего не меняет.
 */
const TOKEN_SEGMENT =
  /(\/(?:api\/v1\/)?(?:invitations|password-resets)\/)(?!request(?:[/?#]|$))([^/?#]+)/gi;

/** Маскирует одноразовые токены в URL-пути с защитой от регистра, `//` и `%xx`. */
export function maskTokenPath(rawPath: string): string {
  let working = rawPath.trim();
  if (/^https?:\/\//i.test(working)) {
    try {
      const parsed = new URL(working);
      working = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      // невалидный absolute URL — обрабатываем как обычный путь ниже
    }
  }
  const splitIdx = working.search(/[?#]/);
  const pathname = splitIdx === -1 ? working : working.slice(0, splitIdx);
  const suffix = splitIdx === -1 ? '' : working.slice(splitIdx);
  const normalizedPathname = decodePathSegments(pathname).replace(/\/{2,}/g, '/');
  return normalizedPathname.replace(TOKEN_SEGMENT, '$1[redacted]') + suffix;
}
