/**
 * Публичные маршруты (`@Public`: без аутентификации вообще) для RBAC-инвентаризации (I8, #320, #334).
 * Вынесены из `rbac-inventory.reasons.ts` по правилу I5 (≤ 300 строк).
 */
export const INTENTIONALLY_PUBLIC: Record<string, string> = {
  'GET /health': 'проба живости для docker/мониторинга',
  'GET /health/live': 'проба живости для docker/мониторинга',
  'GET /health/ready': 'проба готовности для docker/мониторинга',
  'POST /auth/login': 'вход — до аутентификации по определению',
  'POST /auth/refresh': 'ротация по httpOnly refresh-cookie (access истёк)',
  'POST /auth/logout': 'отзыв сессии по refresh-cookie (access мог истечь)',
  'GET /auth/capabilities':
    'публичная готовность системной почты для ссылки «Забыли пароль?» (#1486)',
  // Одноразовые ссылки приглашения/сброса (#101, #1486): гость ещё без учётки;
  // токен одноразовый, двухуровневый троттлинг и анти-enumeration — в сервисе.
  'POST /password-resets/request':
    'самостоятельный запрос сброса пароля по почте с IP/email троттлингом (#1486)',
  'GET /invitations/:token': 'публичная ссылка приглашения: инфо для префилла формы',
  'POST /invitations/:token/accept': 'принятие приглашения: сверка почты и установка пароля',
  'GET /password-resets/:token': 'публичная ссылка сброса пароля: инфо для формы',
  'POST /password-resets/:token/accept': 'установка нового пароля по одноразовой ссылке',
  'GET /desktop/config': 'оболочка читает имя сервера и минимальную версию до входа',
  'GET /files/:id/content': 'подписанная ссылка (HMAC + срок) — доступ проверен при выдаче',
  'GET /files/:id/derivative/:kind':
    'подписанная ссылка (HMAC + срок) — доступ проверен при выдаче',
  'GET /files/office-config': 'параметры движка просмотра без данных пользователя',
  'POST /files/:id/office-callback':
    'вызов ONLYOFFICE DS — отправитель проверяется verifySender (JWT DS)',
};
