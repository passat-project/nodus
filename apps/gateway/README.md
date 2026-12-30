# apps/gateway — @nodus/gateway

WebSocket-gateway портала (I1: отдельный процесс): Socket.IO — auth-хендшейк,
комнаты бесед, fanout доменных событий всех модулей (`chat.*` включая стикеры, `task.*`,
`workflow.*`, `notification.*`, `absence.*` (график отсутствий, ADR-0057 — всем:
`presence`), `directory.user.deactivated`,
`directory.user.password_reset_issued`) из Redis Stream,
«печатает…», presence. Спека — issue #104 (трек M13).

## Запуск

- `pnpm dev` — `node --watch src/main.ts` (Node 24 исполняет TS напрямую, type stripping; поэтому относительные импорты — с `.ts`-расширением, tsc переписывает их на `.js` при сборке через `rewriteRelativeImportExtensions`).
- `pnpm build && pnpm start` — прод-режим из `dist/`.
- Порт: `GATEWAY_PORT` (по умолчанию 3002); проверка живости — `GET /health`
  (200/`ok`; 503/`unavailable` — нет соединения с Redis или чтение стрима не
  удаётся дольше 30 с, AUD-021; порог согласован с healthcheck compose).
- Env (zod на старте): `JWT_SECRET` (тот же, что у apps/api), `REDIS_URL`, `DATABASE_URL`. В docker-compose переменные пробрасываются сервису.

## Архитектура

- **Fanout**: api после коммита пишет доменные события в outbox (`events`); издатель
  `RedisStreamPublisher` (apps/api, `core/events`) публикует ВСЕ события outbox
  в Redis Stream `nodus:domain:events` (`DOMAIN_EVENTS_STREAM`; опрос хвоста `fanout_at IS NULL`, 50 мс — бюджет
  p95 доставки < 200 мс; метка ставится после XADD, поздно закоммиченное
  событие догоняет следующим тиком — аудит #123). Gateway — consumer group `nodus:gateway` (XREADGROUP
  BLOCK), рассылает envelope **`{ type, payload, seq, ts, actorId?, originTabId? }`** (канон
  api-conventions.md; seq = events.seq, глобальный порядок; actorId — автор
  действия из `events.actor_id`, `originTabId` — идентификатор вкладки-инициатора
  из `events.origin_tab_id`, #1967: клиент гасит эхо только текущей вкладки, не
  глуша правки второй вкладки того же пользователя; у системных и обезличенных
  broadcast-событий оба поля вырезаются) по комнатам из
  payload (`route-envelope.ts`). Группа создаётся на `$` — историю не ретранслируем: клиент,
  пропустивший события, ресинхронизируется рефечем (сервер — истина).
  **Потеря группы чтения лечится сама** (AUD-021): `NOGROUP` в цикле чтения
  или обслуживания → группа пересоздаётся с позиции «новые» и доставка
  продолжается без перезапуска контейнера. События за время простоя в
  realtime не доставляются — клиент догонит рефечем при переподключении.
  Health при этом честный: `/health` отдаёт 503, если чтение не удаётся
  дольше 30 с (или нет соединения с Redis), и 200 после восстановления.
- **ACK: poison — да, инфраструктурный сбой — нет (#810)**: битый JSON или
  неконтрактный envelope (`realtimeEnvelopeSchema`) логируется `warn`-ом и
  ACK-ается — ретрай не поможет, группа не блокируется. Подтверждённые записи
  пачки ACK-аются одним батчевым `XACK` (#1431). Ошибка доставки
  (membership/Postgres, Redis, исключение маршрутизации) **не ACK-ается**:
  запись остаётся в PEL текущего consumer'а, и `XAUTOCLAIM` (idle > 60 с)
  доставит её после восстановления (после `MAX_DEFERRED_ATTEMPTS = 5` неудач
  отложенная запись принудительно ACK-ается с warning, чтобы не застревать в PEL).
  Эффекты идемпотентны: клиент дедуплицирует
  `chat.message_sent` по `message.id`, инвалидации кэшей идемпотентны.
- **Обслуживание группы** (`stream-recovery.ts`; при старте и раз в 30 с,
  МЕЖДУ чтениями на том же соединении — параллельно нельзя, команды встали
  бы за XREADGROUP BLOCK): `XAUTOCLAIM` pending-записей с idle > 60 с —
  падение/рестарт между XREADGROUP и XACK (а consumer-имя с pid после
  рестарта новое) больше не теряет события: брошенные записи забирает
  текущий consumer и обрабатывает штатно (эмит + XACK); затем GC сирот —
  `XGROUP DELCONSUMER` чужих consumer'ов с pending = 0 и idle > 10 мин
  (живой BLOCK-reader обновляет idle каждые ≤ 5 с и под порог не попадает).
- **Деактивация и сброс пароля**: `directory.user.deactivated`,
  `directory.user.password_reset_issued` или `directory.user.password_changed`
  из стрима → `io.in(user:{id}).disconnectSockets(true)` — сокет,
  аутентифицированный на хендшейке, не переживает событие; клиент на
  `io server disconnect` сам не переподключается, refresh-сессии отзывает
  auth тем же событием.
- **READ-ONLY Postgres — осознанное исключение I3/I6** (зафиксировано спекой
  #104): gateway не тянет Nest/Prisma ради нескольких SELECT — `isMember` для
  подписки на комнату (без кэша, защита `#252`), `memberIds` для fanout/typing
  (30-секундный кэш + singleflight с эпохой инвалидации по `chat.member_added/removed`, #1431),
  `status` учётки на хендшейке и `display_name/avatar_url` для presence-entries
  (кэш 5 мин + пакетный `userRefs`). Пишет в чужие таблицы никогда.
- **Stateless, но пилот — один инстанс**: горизонтальное масштабирование —
  Redis-адаптер Socket.IO (задел; consumer group уже разделяемая). Доступ из
  браузера — один origin с web (nginx/vite проксируют `/socket.io`), свой
  CORS не настраивается.

## Протокол (клиент ↔ gateway)

| Направление     | Событие                               | Payload                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| клиент → сервер | `conv:join`                           | `{conversationId}` + ack `{ok, error?}` — подписка на комнату беседы (только член; `bad_request`/`forbidden`/`room_limit`/`rate_limited`/`unavailable`; лимит in-flight 5, rate-limit 60/10 с, отдельный PG-пул)                           |
| клиент → сервер | `conv:leave`                          | `{conversationId}`                                                                                                                                                                                                                         |
| клиент → сервер | `chat.typing`                         | `{conversationId, threadRootId?}` — троттл ~3 с на `(userId, conversationId)` + per-user rate-limit 20/10 с; рассылка: conv-комната + user-комнаты участников без автора (threadRootId — печать в трэде: ТОЛЬКО conv-комната, раунд 3)     |
| клиент → сервер | `presence.activity`                   | `{active: boolean}` — сигнал активности/неактивности сокета (#772; антифлуд 20/10 с на пользователя по всем сокетам); клиент шлёт при connect, смене `presenceActive` и heartbeat раз в 60 с; порог `away` — 5 мин, фоновый `sweep` — 30 с |
| сервер → клиент | `chat.*` (каталог api-conventions.md) | envelope `{type, payload, seq, ts, actorId?, originTabId?}`                                                                                                                                                                                |
| сервер → клиент | `chat.typing`                         | `{conversationId, userId, threadRootId?}` — кроме сокетов автора; threadRootId показывает шапка окна треда, списки бесед его игнорируют                                                                                                    |
| сервер → клиент | `presence.snapshot`                   | `{entries: PresenceEntry[]}` — подключившемуся                                                                                                                                                                                             |
| сервер → клиент | `presence.updated`                    | `PresenceEntry` — всем (комната `presence`)                                                                                                                                                                                                |

Комнаты: `conv:{conversationId}` — join только членам, потолок 50/сокет;
`user:{userId}` и `session:{sid}` — автоматически после auth; `presence` — все аутентифицированные.

Роутинг событий: беседа → `conv:{id}`; `message_sent/edited/deleted` → плюс
user-комнаты участников (список бесед); `message_read` → `conv:{id}` +
`user:{reader}` + (при первом чужом прочтении последнего корневого сообщения,
#1880) `user:{notifyAuthorId}` через `.except(conv:{id})` после перепроверки
актуального членства на fanout-пуле (`isMemberForFanout`, защита от TOCTOU и
PEL-ретраев после исключения или удаления беседы), чтобы двойная галочка в
списке чатов обновлялась у автора вне открытой беседы без шторма в больших
чатах (служебное поле `notifyAuthorId` вырезается до отправки клиентам);
`conversation_created/member_added` → user-комнаты затронутых.
**`chat.typing` (раунд 2 #104, модель Telegram; раунд 3 — трэды)**: помимо
комнаты беседы — user-комнаты остальных участников (SELECT members,
механизм message_sent) — индикатор живёт и в СПИСКЕ чатов; автор из
user-рассылки исключён (свои вкладки свою печать не видят), своя печать не
показывается и на клиенте. Печать с `threadRootId` (раунд 3) идёт ТОЛЬКО в
conv-комнату (троттл-ключ включает root): индикатор — шапка окна треда, в
список бесед и шапки каналов не попадает.
`task.*` → user-комнаты из `payload.audience`; `kb.*` (`route-kb-event.ts`, #1709, #2039) → payload сужается до `{ spaceId?, pageId?, projectId?, affectsSubtree? }` (явный флаг смены заголовка/статуса родителя без утечки `affectedPageIds` и без оракула скрытых потомков), при `realtimeBroadcast: true` уходит в `presence` без `actorId`, иначе строго в `user:{id}` из `payload.audience`; `notification.*` → `user:{userId}` (`notification.dispatch_batch` (#1278, #1281) разворачивается в `route-notification-batch.ts` из компактного `{ shared, recipients }` и legacy `{ items }` в штатные клиентские `notification.dispatch_requested` строго в комнату `user:{userId}`).
`workflow.*` (#428, ADR-0024) — только каталожные события (`WORKFLOW_CATALOG_EVENTS`:
`type_created / type_updated / type_archived / published / layout_changed`) → комната
`presence` (схемы видят все); список явный, а не префикс: у ADR-0025 будут
некаталожные `workflow.*` со своей адресацией.
`custom_field.definition_changed`, `dictionary.*` (#431) и `project.node_kind_changed`
(#556, ADR-0030 «Реализация») — каталожные: комната `presence`, явные списки
`CUSTOM_FIELD_CATALOG_EVENTS`/`DICTIONARY_CATALOG_EVENTS`/`PROJECT_CATALOG_EVENTS`;
виды папок без персональных данных, а события самих узлов проекта
(`NODE_CREATED`/`NODE_UPDATED`/`NODE_MOVED`/`NODE_DELETED`) доставляются адресно
участникам проекта через `PROJECT_AUDIENCE_EVENTS` (#1454).
`chat.sticker_*` (#318, беседы нет): установка/снятие пака → `user:{userId}`;
содержимое пака — корпоративный → комната `presence` (все аутентифицированные
сокеты), личный → user-комнаты `payload.audience` (владелец + установившие).
`audience` — служебное поле адресации: gateway вырезает его из envelope до
emit для ВСЕХ событий (#328); доменные составы событий беседы
(`memberIds`/`userIds`) — данные события, клиенту остаются.
Клиент применяет события с полным DTO локально в кэш (эхо `message_sent`
заменяет темп по `clientMessageId`, канон api-conventions.md и
`apps/web/src/shared/chat/ws-apply.ts`), остальные — сигнал к инвалидации/
рефечу; порядок seq может нарушаться поздними коммитами транзакций api —
клиент сверяет по seq сообщений беседы, это безопасно.

## Известные границы (заделы)

- **Reconnect-догрузка по seq**: клиент хранит seq (в envelope), но REST-эндпоинт
  `/events?after_seq=` ещё не нужен — после reconnect клиент инвалидирует всё
  чат-дерево ключей и рефечит. Появится при масштабировании истории.
- **Auth**: HS256 (алгоритм закреплён явно), проверка стоп-листа `nodus:auth:revoked-before:<userId>` и `nodus:auth:revoked-sid:<sid>` одним `MGET` на неблокирующем `gateway:auth`, плюс локальный 16-минутный in-memory watermark (`LocalRevocationCache`, перекрывает 15-мин TTL access-JWT с запасом) с TOCTOU-перепроверкой после `isActiveUser` и `socket.join`. Одиночный отзыв (`directory.user.session_revoked`) рвёт сокеты в `session:{sid}`, а фоновый sweep каждые 30 с проверяет `exp` на открытых сокетах и отправляет `auth:reauth` при истечении JWT. При жёстком отзыве (деактивация, сброс/смена пароля, отзыв сессий и `logout-all`) сокеты получают `auth:revoked` перед разрывом, чтобы клиент локально вышел без попытки refresh; мягкая переавторизация (`allowReauth`, `role_access_changed`, истёкший JWT) по-прежнему идёт через `auth:reauth`. Статус учётки перечитывается на каждом хендшейке (#320, `isActiveUser`). `/health` отдаёт `503`, если fanout не запущен или consumer group не создана.
- **Presence**: состояния `online` / `away` / `offline` (#772: `online`, если есть активный сокет ≤ 5 мин; `away`, если сокеты есть, но все неактивны; `offline`, если сокетов нет); эфемерно в памяти процесса gateway (в БД не хранится; общий Redis-слой для нескольких инстансов — отдельный issue). При штатном разрыве последнего сокета (15-минутный `auth:reauth`, F5, краткий обрыв сети) действует **grace-окно 12 с** (`PRESENCE_DISCONNECT_GRACE_MS`, #1844): статус и Redis-ключ не сбрасываются, а при переподключении клиент передаёт начальный `presenceActive` прямо в хендшейке (исключая вспышку `away → online → away`); при принудительном отзыве сессии/деактивации переход в `offline` остаётся мгновенным. Дополнительно состояние `online` зеркалируется в Redis-ключ `nodus:presence:online:<userId>` (`EX 150`, троттлинг `SET` 30 с со сбросом при `DEL` на переходе в `away`/`offline`) через неблокирующее соединение `authRedis` (fail-open, #1624) — `apps/api` читает его одним `MGET` для мультидевайсной паузы Web Push. Снимок (`presence.snapshot`) приходит подключению и включает `away` и пользователей в grace-окне; `presence.updated` рассылается всем только при смене агрегированного статуса.
- Структурное логирование (pino) — вместе с core-механизмами (issue #2/#3).

## Тесты

- Unit (`pnpm test`): auth-верификатор, троттл typing, роутинг fanout
  (включая отключение сокетов деактивированного), обслуживание группы
  (XAUTOCLAIM-перехват + GC сирот), восстановление после `NOGROUP`
  (пересоздание группы, доставка продолжается), `/health` по состоянию
  потребителя (200/503), presence-переходы, conv:join/leave
  (членство, потолок, идемпотентность).
- Integration (`pnpm test:integration`, живые PG/Redis): собственный контур —
  БД `nodus_gateway_test` с минимальным срезом читаемых таблиц, Redis — db 15
  (`@nodus/config/test-env`, громкий отказ при чужом db, #332); socket.io-client
  против живого сервера; публикация в стрим XADD-ом contract-ного envelope;
  удаление группы чтения `XGROUP DESTROY` → доставка возобновляется без
  перезапуска (AUD-021).
  api-сторона публикации покрыта apps/api/test/integration/chat-realtime-fanout.
- Нагрузка (k6 0.58, `docker run --rm grafana/k6:0.58.0`, из репо
  `MSYS_NO_PATHCONV=1`, api/gateway доступны как `host.docker.internal`):
  - `perf/ws-spike.js` — спайк raw engine.io-фрейминга для k6;
  - `perf/chat-ws-load.js` — прежний профиль: 50 соединений, 10 минут;
  - `perf/super-load.js` — стресс-лестница «предел прочности» (#117): ступени
    300→2000 сокетов, микс операций (отправка 55% / typing 15% / read 15% /
    реакции 10%), метрика доставки на собственном сокете; оркестрация
    `perf/tools/run-ladder.sh`;
  - `perf/churn-storm.js` — волны массовых connect/disconnect (presence-
    snapshot под нагрузкой, утренний вход офиса);
  - `perf/login-storm.js` — честный argon2-логин с постоянной интенсивностью;
  - `perf/hour-soak.js` — часовой профиль НФТ (#119, #473): 300 сокетов, ~500 сообщ/мин
    с реалистичным русским строительным текстом (`REALISTIC_TEXT=1`, запускает FTS и
    векторизацию эпизодов чата на GPU), `chat_delivery_ms p95 < 200 мс`, саморазрывы
    сокетов + внешний рестарт gateway на 30-й минуте (`RESTART_AT=1800`, массовый реконнект),
    а также параллельные сценарии бизнес-API (`portal_api`, 180 req/min, `p95 < 200 мс`),
    мгновенного поиска (`search_instant`, 30 req/min, `p95 < 250 мс`) и гибридного
    семантического поиска (`search_semantic`, 10 req/min, 0 деградаций); оркестрация
    `perf/tools/run-soak.sh` (поддерживает `DOCKER_NET=host`, `ENV_FILE`, `LOG_TAG`, `RESTART_AT=0`).
  - `perf/hybrid-portal-load.js` (+ справочники/multipart-сборщик `perf/lib/hybrid-data.js`, #1432) —
    гибридный офисный профиль через полный продовый путь `Caddy → Nginx → API/Gateway`
    (`BASE_URL`, `HOST_HEADER`): реактивные WS-боты (`reactiveRefetch` в `bot-engine.js` —
    батчевые `unread-summary`/`notifications/summary` и каскад счётчиков после реконнекта),
    счётчики левой рейки, списки с `ILIKE` и BI-виджеты Главной (`POST /home/widgets/query`),
    аватарки/304 и детерминированная multipart-загрузка PNG через `sharp`, мутации задач `[k6]`,
    быстрый и умный поиск с пагинацией 2-й страницы.
  - `perf/browser-inp-probe.mjs` (#1432) — параллельный браузерный слой (3–5 реальных Chromium
    через Playwright на фоне k6-шторма): замеряет реальный `INP` (p50/p95/max, бюджет `p95 < 200 мс`),
    `LCP`, `CLS`, `Long Tasks (>50ms)` и HTTP `5xx`.
- Мир нагрузки: `perf/tools/bots.mjs` (и шаблон зачистки `perf/tools/cleanup-template.mjs`)
  генерирует ботов-сотрудников, беседы (включая плотную топологию `EXTRA_CONVS_PER_BOT` с
  историей сообщений для `UNREAD_BUCKETS_LATERAL`, #1432) и HS256-токены ботов в `perf/run/world.json`
  (git-ignored, права `0600` без открытого пароля). Поддерживает два режима (#473): локальный dev
  (по паролю админа) и автономный Linux-прод (`ENV_FILE=/srv/nodus/.env`,
  `BOT_PASSWORD=…` — права читаются из `role_permissions`, `argon2id`-хэш считается
  внутри `nodus_api`, собираются `sampleTaskIds`/`sampleLetterIds`/`sampleProjectIds`/`sampleAvatarFileIds`).
  Вычистка: `perf/run/cleanup.sql` (полная, включая задачи `[k6]%`, `message_attachments`,
  `file_objects`, `task_views`, `project_views`, `search_chunks`, `search_documents`,
  `search_chat_backfill_state`, `search_queries`, `events`, `event_deliveries`,
  `audit_logs`, `notifications`, `sessions`, `user_roles`). Общий движок бота —
  `perf/lib/bot-engine.js` (engine.io-фрейминг, join по ack, pending-матчинг доставки,
  опции `realisticText`, `reactiveRefetch`, `BASE_URL`, `HOST_HEADER`).
- Мониторинг прогонов: `perf/tools/monitor.sh` (CPU/RAM ядра и AI-контейнеров
  `embed`/`rerank`/`ocr`/`stt`, `nvidia-smi`, активные PG-сессии, события/мин,
  `search_chunks`, длина стрима, pending consumer-группы и очереди BullMQ `nodus:search-embed:*`)
  и `perf/tools/pg-top.sh` (`reset`/`report` — cache hit ratio БД и ТОП-15 SQL из `pg_stat_statements`
  по `total_exec_time`, `mean_exec_time` и `shared_blks_read`, #1432).

### Известная ловушка: два consumer'а в группе `nodus:gateway`

Любой второй живой reader группы (например, забытый dev-gateway на хосте с
`REDIS_URL=redis://localhost:6379`, контур портов это допускает) ЗАБИРАЕТ
записи XREADGROUP'ом и ACK-ает их в никуда — события чата бесследно
теряются для онлайн-клиентов, pending остаётся 0, ошибок в логах нет.
Перед k6-прогонами против прода: `XINFO CONSUMERS nodus:domain:events
nodus:gateway` — активен должен быть ровно один (`gateway-<pid>` контейнера).
Мёртвых consumer'ов gateway чистит сам (GC сирот, см. «Обслуживание группы»),
но живого сироту GC не лечит и лечить не может — он неотличим от второго
инстанса: молчаливая потеря данных, детект — только pre-flight.
