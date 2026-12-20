/**
 * Маскирование одноразовых токенов в путях логов и аудита (#101, #1486, #1706 W17-27, O6):
 * ссылки приглашения/сброса несут сырой токен в URL. Перед сопоставлением сжимаем
 * повторяющиеся слэши в пути и регистронезависимо заменяем сегмент после
 * `/invitations/` и `/password-resets/` на `[redacted]`, кроме статического
 * маршрута `POST /password-resets/request` (в нём токена нет).
 *
 * Идемпотентно: повторная маскировка уже скрытого пути ничего не меняет.
 */
const TOKEN_SEGMENT =
  /(\/(?:api\/v1\/)?(?:invitations|password-resets)\/)(?!request(?:[/?#]|$))([^/?#]+)/gi;

/** Маскирует одноразовые токены в URL-пути, защищая от обходов регистром и `//`. */
export function maskTokenPath(rawPath: string): string {
  const splitIdx = rawPath.search(/[?#]/);
  const pathname = splitIdx === -1 ? rawPath : rawPath.slice(0, splitIdx);
  const suffix = splitIdx === -1 ? '' : rawPath.slice(splitIdx);
  const normalizedPathname = pathname.replace(/\/{2,}/g, '/');
  return normalizedPathname.replace(TOKEN_SEGMENT, '$1[redacted]') + suffix;
}
