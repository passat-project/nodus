# Фича «Аутентификация» (auth)

Экран входа и сессионный контур портала. Тонкая фича: логика сессии живёт
в shared (`auth-store`, `api-client` — канон в `docs/architecture/patterns.md`,
раздел «Фронтенд»), здесь — только страница и моки.

## Состав

- `pages/login-page.tsx` — форма входа (простая форма по канону: useState +
  нативная валидация email; поле пароля `PasswordInput` с переключателем видимости;
  ошибки — из `errorMessages` по коду ApiError; ссылка
  «Забыли пароль?» справа от «Пароль» с проверкой `GET /auth/capabilities`, #1486).
- `pages/forgot-password-page.tsx` — самостоятельный сброс пароля по почте
  (`/forgot-password`, #1486): общий `PublicAuthShell`, нейтральный экран
  подтверждения и таймер повтора 120 с.
- `components/account-security-dialog.tsx` (+ `lazy-account-security-dialog.tsx`,
  `security-sessions-tab.tsx`, `security-password-tab.tsx`, `api/auth-security-api.ts`,
  `lib/session-device.ts`) — ленивое окно «Безопасность» из меню профиля и мобильного
  меню (#2060): список активных сессий (`GET`/`DELETE /auth/sessions`) с мгновенным
  отзывом других устройств и форма самостоятельной смены пароля (`POST /auth/change-password`).
- `api/mocks/auth-handlers.ts` — MSW: capabilities, login (zod `loginSchema`),
  refresh, me, sessions (`GET`/`DELETE`), change-password (`changePasswordSchema`),
  admin-mode, logout; демо-сессия любыми валидными по форме данными, logout
  ставит cookie-метку `dead` (экран входа в демо работает честно).

## Контракты (packages/contracts/auth)

`authCapabilitiesSchema`, `loginSchema`, `authTokensSchema`, `changePasswordSchema`, `sessionInfoSchema`.
Политика паролей — `passwordSchema` (12–128, регистры, цифра, спецсимвол —
любой не-буквенно-цифровой; хэширование на бэке — навык auth-password-hashing,
Argon2id).

## Поток сессии (кратко; канон — patterns.md)

login → access в память (`auth-store`, не localStorage) + refresh httpOnly-cookie
`nodus_refresh` → `bootstrap` при старте SPA (живой refresh = молчаливый вход) →
401 на любом запросе = один прозрачный refresh с дедупом параллельных вызовов
(`refreshInFlight`) → повтор запроса, только если ответ refresh выпущен тому же
аккаунту (`userId` в контракте; иначе токен не применяется, сессия вкладки
мертва — вход заново, #747). При успешном `tryRefresh()` в авторизованной сессии
`user.permissions` синхронно обновляются из свежего access-JWT, а при WS-сигнале
`auth:reauth` с причиной `role_access_changed` дополнительно вызывается `refreshMe()`
(`/auth/me`) с проверкой совпадения `accessToken` (#1639). Жёсткий отзыв доступа
(`auth:revoked`: деактивация, сброс/смена пароля, отзыв сессий) вызывает
`forceLogout()` — локальный сброс сессии, кэшей, карточек и Web Push без запроса refresh.
Logout → 204 + cookie `dead`, стор чистится.
Анонимный старт (`/login`, `/reset/:token`, `/invite/:token`) сброс сессии не запускает —
при мёртвой cookie `bootstrap` просто ставит `anonymous`; кэш запросов очищается только
при переходе от реально вошедшего пользователя (выход, смена аккаунта, мёртвая сессия, #1789).
Сброс сессии удаляет пользовательские запросы целиком, но сохраняет активные публичные
запросы (`meta.publicSession`: возможности входа, одноразовая ссылка сброса/приглашения) —
иначе смонтированная публичная страница навсегда залипает в загрузке (#1789).

## Лимиты

- Запоминания «остаться в системе» нет — сессия ровно refresh-cookie (MVP).
