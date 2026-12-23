# Модуль auth (ядро)

Логин, JWT/refresh, сессии. Аутентификация — глобальный `JwtAuthGuard`
(default-deny, I8): закрыто всё, кроме `@Public()` (health, `/auth/capabilities`, `/auth/login`, `/auth/refresh`, `/auth/logout`).

## Контракты (`@nodus/contracts`)

`authCapabilitiesSchema`, `loginSchema`, `authTokensSchema`, `changePasswordSchema`, `sessionInfoSchema`, `AuthUser`, `Permission`.

## Эндпоинты (`/api/v1/auth`)

| Метод  | Маршрут            | Доступ          | Назначение                                                                               |
| ------ | ------------------ | --------------- | ---------------------------------------------------------------------------------------- |
| GET    | `/capabilities`    | public          | готовность системной почты (`{ passwordResetByEmail: boolean }`, #1486)                  |
| POST   | `/login`           | public          | email (без учёта регистра и крайних пробелов, #321)+пароль → access-JWT + refresh-cookie |
| POST   | `/refresh`         | public (cookie) | ротация refresh, новый access                                                            |
| POST   | `/logout`          | public (cookie) | отзыв текущей сессии (идемпотентен)                                                      |
| POST   | `/logout-all`      | auth            | отзыв всех сессий                                                                        |
| GET    | `/me`              | auth            | AuthUser (перечитывается из БД — свежие права/статус) + `modules` + `avatarUrl`          |
| GET    | `/sessions`        | auth            | активные сессии (current помечена)                                                       |
| DELETE | `/sessions/:id`    | auth            | отзыв чужой сессии (текущую — только logout)                                             |
| POST   | `/change-password` | auth            | проверка старого; отзыв остальных сессий                                                 |

## Механика

- **Права — из порта ролей** (#379, ADR-0034 п. 4): `IdentityLoader` (`identity.loader.ts`) собирает профиль из `AuthRepository.findProfileById` и права из `ROLE_MEMBERSHIP_READER` (прямые роли ∪ роли управленческого подразделения и всех предков) строго с `{ fresh: true }` в обход 30-секундного кэша прав (`org-role-cache.ts`, #1431), чтобы выпуск/refresh JWT никогда не получал устаревшие права (AUD-002). Это единственный источник прав для входа (`LocalAuthProvider`), `refresh` и `/auth/me`.
- **Модули и аватар в карточке** (Р14 #52, #1299): `/auth/me` добавляет `modules` (ключи включённых фичефлагов `FeatureFlagService.enabledModules`) и подписанный `avatarUrl` текущего пользователя (`SignedUrlService.fileContentUrl`, `null` без фото); в JWT оба поля не кладутся. Веб по `modules` не зовёт маршруты выключенного модуля (`projects-available`), а `avatarUrl` сразу прогревает в кэше браузера для оптимистичных сообщений и топбара.
- **Пароли**: Argon2id (RFC 9106: 64 MiB / t=3 / p=4) через core `PasswordService`; `needsRehash` — прозрачный апгрейд при логине; dummy-hash против user-enumeration; политика 12–128 символов, заглавная и строчная буквы, цифра, спецсимвол (любой не-буквенно-цифровой, zod в contracts).
- **Access-JWT**: 15 мин (`JWT_ACCESS_TTL_SECONDS`, алгоритм `HS256` закреплён явно), payload = AuthUser + `sid`; stateless + **стоп-лист уволенных и отозванных сессий** (`revoked-users.store.ts`, #333): деактивация/reset/logoutAll пишут `nodus:auth:revoked-before:<userId>` с запасом `+5 с`, смена прав/ролей — с `marginSeconds: 0` (закрывает 1-секундное окно без 5-секундного шторма), смена пароля с сохранением текущей сессии / авто-входа — с `marginSeconds: -1` в паре с отзывом чужих сессий по `sid`, а отзыв одиночной сессии (`logout`, `DELETE /sessions/:id`) пишет `nodus:auth:revoked-sid:<sid>` и эмитит `directory.user.session_revoked` (с критичным outbox-обработчиком `SessionRevocationEventsHandler`). Проверка `isRevoked(sub, iat, sid)` идёт одним `MGET` в `JwtAuthGuard`, `onRequest`-хуке `/api/docs*` и `rate-limit`; при недоступном Redis — fallback по статусу пользователя и `session.revokedAt` в БД.
- **Refresh**: opaque-токен 30 дней в httpOnly-cookie `nodus_refresh` (path `/api/v1/auth`, SameSite=Lax, Secure в production). Формат `<uuid>.<token>` (строгий UUID-regex, защита от 400/P2023); при `AUTH_SESSION_INVALID` и в `finally` у `logout` cookie очищается. В БД только SHA-256 хэши (текущий + предыдущий).
- **Ротация с reuse-detection и grace-кэшем**: предъявление предыдущего токена ПОСЛЕ leeway-окна 10 с = компрометация → отзыв сессии (`revoked-sid` + `USER_SESSION_REVOKED`) + аудит `auth.session_reuse_detected`. В пределах 10 с проигравшие гонку вкладки получают тот же выигравший `refreshToken` из шифрованного Redis-кэша (`RefreshGraceCacheService` через `SecretBoxService`, без повторной ротации) и свежий `accessToken`; SPA координирует refresh между вкладками через `navigator.locks` и `BroadcastChannel` (`auth-tab-sync.ts`).
- **Брутфорс-защита**: пер-аккаунтный счётчик неудач в Redis (`LoginThrottleService`, 10 неудач / 10 минут, сброс при успехе) — устойчив к NAT офиса; ответ не выдаёт факт блокировки (тот же `AUTH_INVALID_CREDENTIALS`), аудит `auth.login_throttled`. Недоступный Redis — запасной счётчик в памяти процесса с тем же окном и порогом (AUD-006), сброс при успехе; не делится между экземплярами — приемлемо для одного процесса api; лог `error` не чаще раза в минуту. Fail-closed нет: отказ Redis не роняет вход. INCR+EXPIRE — одним Lua-скриптом, иначе сбой между командами оставил бы вечную блокировку. Принятый трейдофф OWASP: lockout-DoS — злоумышленник может держать чужую учётку на паузе, зная email (смягчение: окно 10 минут, без накопления). Плюс базовый rate-limit 300/мин (`main.ts` + `core/http/rate-limit-key.ts`, в `NODE_ENV=test` выключен): для `/api/v1/auth/*`, `/api/v1/invitations/*`, `/api/v1/password-resets/*` и анонимов — строго по IP, для остальных авторизованных маршрутов — по верифицированному `userId` из JWT (#1431, чтобы офис за общим NAT не делил один бакет).
- **Смена пароля**: отзывает все сессии, кроме текущей (идентификатор текущей сессии берётся приоритетно из верифицированного `payload.sid` access-JWT в `JwtAuthGuard`, с fallback на refresh-cookie; без текущей отзовутся все с `marginSeconds: 5`); отозванные `sid` фиксируются в `revoked-sid:<sid>` и в outbox `USER_SESSIONS_REVOKED`.
- **Аудит**: `auth.login` / `auth.login_failed` (из сервиса, с email) / `auth.logout*`, `auth.change_password`, `auth.session_revoke`.

## События

- Подписчик `OrgRoleCacheInvalidatorHandler` (`events/org-role-cache-invalidator.handler.ts`, #1431, W17-28) — зарегистрирован ПЕРВЫМ в `AuthModule` (до обработчиков отзыва токенов), мгновенно сбрасывает 30-секундный кэш оргструктуры и ролей (`invalidateAllOrgRoleCaches`) по 13 событиям `directory.*` (включая `USER_DELETED` и `INVITATION_ACCEPTED`) и рассылает межпроцессный сигнал инвалидации в Redis Pub/Sub канал `nodus:org-role-cache:invalidate` (через fail-fast `runRedisCommand`, со сбросом локального кэша при повторном `ready` после reconnect).
- Подписчик `directory.user.deactivated` (`events/user-deactivated.handler.ts`) — стоп-лист access-токенов (момент = `createdAt` события) и отзыв всех сессий деактивированного.
- Подписчик `directory.role.access_changed` (`events/role-access-changed.handler.ts`) — стоп-лист для `userIds` из payload: смена состава роли или её прав (#866, AUD-002).
- Подписчик `directory.user.updated` (`events/user-roles-changed.handler.ts`) — стоп-лист сотрудника, если `changedFields` содержит `roleIds` или `departmentId` (смена ролей/подразделения карточкой, #866, AUD-002); прочие правки профиля токены не трогают.

## Точка расширения (I13)

`AuthProvider` (токен `AUTH_PROVIDER`): `verifyCredentials(email, password) → AuthIdentity | null`.
Сейчас — `LocalAuthProvider`; Keycloak/LDAP в V2 подменяют реализацию без смены контрактов.

## Конфигурация (env)

`JWT_SECRET` (≥32, обязателен), `JWT_ACCESS_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_DAYS` (30), `COOKIE_SECURE` (по умолчанию = `NODE_ENV=production`, единый `parseBooleanEnv`, в `production` значение `false` запрещено при старте — W17-17).

## Приглашённые и сброс пароля (#101, ADR-0054)

- **Вход до активации:** `POST /login` по email приглашённого отвечает `403 AUTH_ACCOUNT_NOT_ACTIVATED` до проверки пароля (анти-enumeration осознанно ослаблен — O1); неудача считается в троттлинге входа, аудит `auth.login_failed` с `reason: 'not_activated'`. `passwordHash = NULL` проверяется dummy-хэшем (тайминг).
- **Сброс пароля:** модуль directory выпускает одноразовую ссылку и при админском сбросе шлёт `directory.user.password_reset_issued`; подписчик `PasswordCredentialEventsHandler` гасит сессии, созданные ДО события (идемпотентно возвращая и записывая их `sid` в `revoked-sid:<sid>`), и ставит стоп-лист access-токенов (момент события +5 с, #333) — HTTP-доступ пропадает сразу; gateway по тому же событию рвёт открытые сокеты и проверяет стоп-лист на хендшейке. При самостоятельном запросе «Забыли пароль?» (#1486) directory эмитит `directory.user.password_reset_requested`, на который auth **не** подписан (защита от DoS чужих сессий). Смена пароля (`password_changed`) гасит сессии, созданные до события (с записью их `sid` в `revoked-sid:<sid>`), и ставит стоп-лист access-токенов с `marginSeconds: -1` (итого `floor(eventTime / 1000) - 1`, аналогично `changePassword` SEC-06): старые сессии блокируются по `sid` немедленно, а свежий токен авто-входа после установки пароля в ту же секунду не отклоняется.
- **Пароль знает только сотрудник:** админ не придумывает и не видит пароль; после установки нового — авто-вход обычным `/auth/login`.

## Лимиты

- Сессия: скользящие 30 дней; список сессий — без пагинации (десятки на пользователя).
- Нет TOTP 2FA (V2, за `AuthProvider` и почтой); сброс пароля — ссылкой из directory (#101).

## Документация (OpenAPI, I2)

Эндпоинты аннотированы для генерации спеки из кода (ADR-0006): схемы тела/ответов —
те же контракты (`loginSchema`, `authTokensSchema`, `sessionInfoSchema`, `authUserSchema`),
защита — `@ApiBearerAuth` на непубличных, ошибки — `@ApiErrors`, мутации — `@ApiIdempotencyKey`.
