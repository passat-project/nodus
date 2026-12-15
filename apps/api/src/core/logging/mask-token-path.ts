/**
 * Маскирование одноразовых токенов в путях логов и аудита (#101, #1486, O6):
 * ссылки приглашения/сброса несут сырой токен в URL. Заменяем сегмент после
 * `/invitations/` и `/password-resets/` на `[redacted]`, кроме статического
 * маршрута `POST /password-resets/request` (в нём токена нет).
 *
 * Идемпотентно: повторная маскировка уже скрытого пути ничего не меняет.
 */
const TOKEN_SEGMENT =
  /(\/(?:api\/v1\/)?(?:invitations|password-resets)\/)(?!request(?:[/?#]|$))([^/?#]+)/g;

export function maskTokenPath(path: string): string {
  return path.replace(TOKEN_SEGMENT, '$1[redacted]');
}
