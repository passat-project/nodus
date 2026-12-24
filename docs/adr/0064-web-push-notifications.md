# ADR-0064: Web Push уведомления для мобильного PWA (`web-push` + RFC 8030 Declarative Web Push)

- **Статус:** Принят
- **Дата:** 2026-12-07
- **Связано:** issue #1283, ADR-0016 (уведомления), ADR-0017 (приоритеты), ADR-0050 (приватность конфиденциальных писем)

## Контекст

Корпоративный портал Nodus работает на телефонах сотрудников как устанавливаемое PWA (iOS 16.4+ / Android) без публикации в App Store и Google Play. Для доставки сообщений, упоминаний, задач и «Важных» уведомлений на заблокированный экран телефона нужен серверный контур Web Push (RFC 8030 + VAPID RFC 8292 + шифрование полезной нагрузки RFC 8291).

При этом Nodus обязан соблюдать инварианты:
- **I11 (zero cloud по умолчанию):** без явного включения администратором (`WEB_PUSH_ENABLED=true`) портал не совершает ни одного исходящего запроса.
- **I1 (монолит) и неблокирующий outbox:** медленные внешние push-сервисы не должны блокировать `EventDispatcher`.
- **Безопасность и приватность:** защита от SSRF (allowlist push-доменов + проверка IP перед подключением против DNS rebinding), немедленный отзыв подписок при увольнении / `logout-all` / смене пароля, маскирование содержимого конфиденциальных писем и секретных проектов на экране блокировки.

## Решение

1. **Библиотека `web-push` (`apps/api`):** используем проверенную реализацию шифрования `aes128gcm` (RFC 8291) и подписи VAPID JWT (RFC 8292) без самописной криптографии.
2. **Единый формат Declarative Web Push (`web_push: 8030`):** payload содержит `notification` (`title`, `body`, `icon`, `navigate`, `tag`, `app_badge`, `data`) — нативно отображается Safari iOS 18.4+/26 и обратно совместимо обрабатывается `apps/web/public/sw.js` на Android Chrome и iOS 16.4–18.3. `icon` — подписанный same-origin аватар актора с фолбэком на логотип Nodus (#1325), чтобы Android не рисовал серый кружок с буквой домена. URL перехода (`navigate` и `data.url`) помечается одноразовым параметром `nodus_push_open=1` (#1837, #1844), который клиент снимает через `history.replaceState` до монтирования роутера, чтобы видимые сообщения открывшегося чата сразу отмечались прочитанными без нарушения защиты от фантомных прочтений (ADR-0038).
3. **Асинхронная очередь BullMQ (`notification-web-push`) и мультидевайс-пауза (#1624):** `DispatchHandler` и `DispatchBatchWebPushHandler` ставят задачи в очередь (или no-op при `WEB_PUSH_ENABLED=false`), явно исключая правки сообщений `chat.message_edited` (на телефон не отправляются). При активном ПК (`nodus:presence:online:<userId>` в Redis, зеркалируемом `apps/gateway` с TTL 150 с и мгновенным `DEL` при `away`/`offline`) `WebPushQueue` одним `MGET` (таймаут 150 мс, fail-open) откладывает доставку на `30 с` (для `urgent` — `3 с` при `online` / `0 с` в фоне; базовый буфер для чатов в фоне — `3 с`). Перед отправкой `WebPushWorker` перепроверяет `read_at` и точечный PK-метод `CHAT_MEMBERSHIP_READER.memberState` (`snoozed`, `muted`, `lastReadSeq`, и `lastReadAt >= created_at` для `chat.mention` из правки).
4. **Многослойный SSRF-контроль:** allowlist доменов реальных push-провайдеров (`fcm.googleapis.com`, `android.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`), запрет нестандартных портов и trailing dot, а также `https.Agent` с кастомным `lookup`, отклоняющим любые приватные/зарезервированные IPv4/IPv6 (включая NAT64/6to4) перед TCP-соединением.
5. **Жизненный цикл и приватность:**
   - Таблица `push_subscriptions` хранит ключи `p256dh` (65 байт несжатой точки P-256) и `auth` (16 байт), лимит 20 устройств на сотрудника в транзакции.
   - Подписчики на `directory.user.deactivated`, `directory.user.sessions_revoked`, `directory.user.password_reset_issued`, `directory.user.password_changed` удаляют все push-подписки сотрудника; доступен удалённый отзыв устройства по `DELETE /api/v1/notifications/push/subscriptions/:id`.
   - Для конфиденциальных писем, конфиденциальных задач и секретных проектов (проверка через существующие read-порты `LETTER_CHAT_READER`, `TASK_PROJECT_READER`, `PROJECT_READER`, `CHAT_MEMBERSHIP_READER`, fail-closed) на экран блокировки уходит только обезличенный текст без темы и превью.

## Последствия

- Сотрудники получают нативные push-уведомления на iPhone и Android с переходом в нужный чат/задачу/письмо и бейджем на иконке.
- Секретный VAPID-ключ хранится только в `.env` сервера; при `WEB_PUSH_ENABLED=false` (значение по умолчанию) контур полностью неактивен.
- Внешние push-провайдеры (Apple APNs / Google FCM / Mozilla / WNS) получают только зашифрованный по RFC 8291 ciphertext; на экран блокировки конфиденциальные тексты не попадают.
