# Модуль notifications (#100, ADR-0016; приоритеты — ADR-0017)

Живые обновления и уведомления: журнал доставок в БД — источник истины («как
в Телеге»), WS только будит. Приоритеты `urgent | high | medium | low` (UI:
Важное/Высокий/Средний/Низкий — единое слово «Важное» для яруса urgent,
#177) — абстрактная шкала важности, отвязанная от смысла события; маппинг
kind → priority — декларативная таблица (`priority-resolver.ts`, ADR-0017).
Повторы BullMQ (непрочитавшим важное — пуш каждые 5 минут до часа),
анти-свалка (группировка по источнику, журнал-список низкого,
авто-архивация 7 дней, cap 999+). Ack-механика выпилена (ревизия модели
«важного» 05.10: действий получателя нет, повторы гасит прочтение).

## Конвейер подключения нового вида уведомлений (ADR-0017)

Любой модуль (задачи, проекты, корреспонденция…) подключает свои события к
центру ровно по этой цепочке — ядро не правится:

1. **Доменное событие** модуля-владельца публикуется через outbox (I9);
   новое имя события — сначала в каталог `docs/architecture/api-conventions.md`.
2. **Хендлер** `events/<событие>.handler.ts` здесь: `static readonly eventType`,
   гейт фичефлага, получатели (read-порт или payload), сборка строк
   `NotificationInsert` через `NotificationsService` (тонкие обёртки над
   чистыми сборщиками `notification-builders.ts` — логику и её тесты держим
   там), эмит
   `notification.dispatch_requested` в той же транзакции. Идемпотентность —
   дедуп `(event_id, user_id)` в `createFromEvent`.
3. **kind** — новое значение в `notificationKindSchema` (`packages/contracts`).
4. **Строка приоритета** в `KIND_PRIORITY` (`priority-resolver.ts`) + **строка
   i18n** в `kindTitles` (`ru-notifications.ts`). Тип `Record<NotificationKind,
NotificationPriority>` не даст собрать код без строки.

Смена важности существующего события = правка одной строки `KIND_PRIORITY`
(вердикт владельца 02.10: маппинг часто меняется в пилоте).

## Контракты

- `@nodus/contracts/notifications/`: `notificationSchema` (строка журнала, включая
  `chat.task_message` и `chat.letter_message` #2021),
  `notificationSummarySchema` (число+точка + `mentions`/`tasks`/`taskChats` для точных счётчиков вкладок Центра + `taskbar: UnreadBuckets` для значка панели задач/трея/вкладки, #1967, #2021, #2081), `listNotificationsQuerySchema`
  (фильтры пилюль + q + afterSeq-дельта), `urgentPolicySchema` (остаток
  дневного лимита важных — заряды молнии), `notificationSettingsSchema` (DND,
  режим концентрации `pauseUntil`, матрица 7 настраиваемых категорий `categories`
  с каналами `bell`/`push`/`taskbar` + системная `urgent`, звук `#2017`).
- Матрица 8 фиксированных категорий (`notification-categories.ts` +
  `notification-bell-filter.sql.ts`, #2021, #1845, #2081): `urgent` (всегда вкл.), `direct`,
  `mentions`, `reactions`, `groups`, `entity_chats`, `tasks`, `work_other`. По умолчанию
  `direct` и `groups` имеют `{ bell: false, push: true, taskbar: true }`, `mentions` и `entity_chats` —
  `{ bell: true, push: true, taskbar: true }`, `tasks` и `work_other` — `{ bell: true, push: true, taskbar: false }`,
  `reactions` — `{ bell: false, push: false, taskbar: false }` (opt-in как в Telegram).
  Фильтр `buildBellVisibilityWhere` применяется в `list` (для `filter !== 'all'`) и в
  `summary` (в том же SQL-запросе `summary` считает и `taskbar` по `buildTaskbarVisibilityWhere`),
  не удаляя строки из истории (`filter = 'all'`). При смене категорий
  `updateSettings` в одной транзакции с `upsertSettings` эмитит `notification.read`
  для мгновенной синхронизации бейджа во всех вкладках (I9), а `settingsCache`
  защищён монотонным счётчиком эпохи `settingsCacheEpoch` от гонки с параллельными чтениями.
- События: `notification.dispatch_requested` (одиночная доставка/повтор; snapshot для
  тоста), `notification.dispatch_batch` (пакет до 200 получателей при групповом fan-out, #1278),
  `notification.read` (гашение — синхронизация вкладок D2; несёт `sourceType`, чтобы клиент
  безусловно гасил не-чатные источники без потери более свежих сообщений беседы, #1624).
- Коды ошибок: `CHAT_URGENT_LIMIT_EXCEEDED`, `CHAT_URGENT_GROUP_TOO_LARGE`
  (проверяются в chat при отправке, I8).

## Таблицы

- `notifications` — журнал: seq (bigserial, курсор дельты), priority, kind,
  источник (source_type/source_id + conversation/message ids), rule_id
  (правило процесса для `rule_disabled`, #1110), preview (текст сообщения или
  причина события), subject_title (название объекта-источника для 2-строчных
  карточек, #1626), urgent_text (полный текст важного), read_at,
  repeats_stopped_at; дедуп `(event_id, user_id)`. Умный поиск `?q=` (`buildSmartSearchSql`, #1964, #2021)
  ищет многословно в любом порядке (`ё ↔ е`, игнор разделителей для шифров/номеров,
  автосмена раскладки) по `preview`, `urgent_text`, `subject_title`, `conversation_title`
  и ФИО автора (`actor_id` через `USER_PROFILE_READER.searchAllByDisplayName`). При диспетчеризации
  `snapshot` несёт `subjectTitle`, `actorId` и подписанный `actorAvatarUrl`
  для тостов.
- `notification_deliveries` — журнал доставок (канал ws/repeat/push + попытка).
- `notification_settings` — DND-расписание, режим концентрации («Пауза» `pause_until`),
  матрица 7 настраиваемых категорий `categories` JSONB (`{ bell, push, taskbar }`, #2021, #2081) и настройки звука
  всплывающих уведомлений per user (`dnd_enabled` 22:00–08:00 по умолчанию #1578;
  `sound_enabled = true`, `sound_preset = 'nodus'` #2017). Частичный патч — один
  `INSERT … ON CONFLICT DO UPDATE` с `COALESCE` и глубоким JSONB-слиянием категорий
  (поле вне патча остаётся из строки/дефолта; параллельные патчи разных полей не теряются). Опциональное серверное переопределение звука (`CustomSoundService`,
  переменные `NOTIFY_CUSTOM_SOUND_*`) отдаётся строго пользователям из белого списка UUID
  в активном окне дат: `GET /notifications/settings` включает read-only поле `customSound`,
  а `GET /notifications/custom-sound` отдаёт проверенный по magic bytes аудиофайл (≤ 256 КБ,
  `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; всем остальным — `404`).
- `push_subscriptions` (#1283, ADR-0064) — подписки браузеров/телефонов на Web Push
  (`user_id`, nullable `session_id` для адресного отзыва по сессии, уникальный `endpoint`, ключи `p256dh`/`auth`, `user_agent`).
  При `WEB_PUSH_ENABLED=false` (дефолт, I11) очередь и воркер не стартуют и не делают
  внешних запросов (`WebPushQueue.isConfigured() === false` → быстрый выход без обращений к БД);
  при `WEB_PUSH_ENABLED=true` одиночные доставки (`DispatchHandler` на
  `notification.dispatch_requested`) и групповые пакеты (`DispatchBatchWebPushHandler` на
  `notification.dispatch_batch`, #1278/#1283) предварительно отсеивают получателей без
  активных подписок одним индексным батч-запросом (`WebPushRepository.findSubscribedUserIds`,
  #1439) и ставят в BullMQ-очередь `notification-web-push` (`WebPushQueue` → `WebPushWorker`)
  только реальных подписчиков, не блокируя `EventDispatcher`. `chat.message_edited`
  (#1624) и `task.deadline_soon` (#1676 — телефон используется как помощник для
  оперативного мессенджера, а не замена десктоп-приложению) на телефон через Web Push
  не отправляются (единый список `WEB_PUSH_EXCLUDED_KINDS` в `@nodus/contracts`). Перед постановкой `WebPushQueue` одним
  `MGET` проверяет активный ПК-presence в Redis (`nodus:presence:online:<userId>`, fail-open,
  таймаут 150 мс) и задаёт индивидуальный grace period в `addBulk`: `urgent` — `3 с` (`online`) /
  `0 с` (`offline`); не-`urgent` — `30 с` (`online`) / `3 с` (`offline` + чат) / `0 с` (`offline` +
  не-чат). В момент отправки `WebPushWorker` перепроверяет `read_at` и актуальное состояние
  участника чата (`CHAT_MEMBERSHIP_READER.memberState`: `muted`, `lastReadSeq`;
  для `chat.mention` — `lastReadAt >= created_at`, #1624; отметка «Посмотреть позже»
  push не глушит, #1960). Доставка идёт в стандарте Declarative Web Push (`web_push: 8030`,
  RFC 8030) с `Urgency: high` для `urgent`/`high`, уважает DND (кроме `urgent`),
  пропускает `low`, проверяет allowlist официальных push-доменов и DNS-rebinding через
  кастомный `https.Agent`, маскирует текст конфиденциальных писем, секретных проектов
  и личных встреч календаря (`WebPushPrivacyService`, `CALENDAR_PRIVACY_READER`, `isPublicToProject` независимо от `projectId`, fail-closed), удаляет протухшие подписки (`404`/`410`/битые
  ключи) и отзывает подписки сотрудника по событиям деактивации, `logout-all`,
  отзыва отдельной сессии (`USER_SESSION_REVOKED`), сброса и смены пароля, смены логина (`USER_EMAIL_CHANGED`, `PushRevoke*Handler`). Иконка уведомления — подписанный
  same-origin аватар актора; без фото/при маске — логотип Nodus (#1325). URL
  перехода (`navigate` и `data.url`) помечается одноразовым параметром
  `nodus_push_open=1` (`web-push-payload.ts`, #1837/#1844), чтобы клиент при
  клике по Web Push сразу отмечал видимые сообщения прочитанными.
  Эндпоинты: `/api/v1/notifications/push/{vapid-key,subscriptions,subscriptions/:id}`.

## Механика

- **Генерация**: подписчики `chat.message_sent/edited/read/deleted/reaction_added`
  (EventDispatcher, дедуп event_deliveries + уникальный индекс). Резолвер —
  чистая функция: автор skip; **ответ в трэде — получатели только наблюдатели
  трэда и @упомянутые (канон раунда 3, #300), остальной состав беседы мимо**;
  **правка сообщения (`chat.message_edited`, #974, #1624)**: по умолчанию
  правка тихая (`notifyReaders: false`) — уведомление `chat.message_edited` не
  создаётся; при `notifyReaders: true` оно создаётся с приоритетом `medium`
  (даже в личных сообщениях, без Web Push) и уходит строго тем, кто уже
  прочитал сообщение до правки (`lastReadSeq >= seq`, с уважением `following` в
  `project_node`, в треде — наблюдателям треда с `thread_root_id`). Новые
  `@упоминания`, добавленные при правке, всегда формируют `chat.mention` (`high`),
  независимо от `notifyReaders`;
  приоритеты `urgent | high | medium | low` (обычный ответ в отслеживаемом треде
  `chat.thread_reply` — `medium`, сообщения в чатах задач/писем — `chat.task_message` /
  `chat.letter_message` `medium`, личное `@упоминание` и прямой ответ `reply` на
  сообщение пользователя — `high`, #1677, #2021);
  kind по контексту события; priority из декларативной таблицы `KIND_PRIORITY`;
  эффективная тишина беседы (`muted = true` или `muted_until > now()` при `mute_mode = 'all'`)
  понижает обычные сообщения до `low`, но `urgent`, `@упоминания` и прямые `reply`
  пробивают тишину; режим `mute_mode = 'sound_only'` сохраняет обычный приоритет и попап
  без звука (#2021). При закрытии/отмене задачи и переносе срока в будущее/снятии
  `TaskNotificationWriter` автоматически гасит устаревшие рабочие уведомления задачи
  (`markReadBySourceKinds`) в той же транзакции, что и запись итогового уведомления (#2021).
  Для ответов тредов `buildInsertsFromMessageEvent` проверяет курсор прочтения конкретного
  треда (`threadReadCursors`), а не общий курсор ленты. «Открытый чат» — подавление
  клиента (контекст вкладки); отметка «Посмотреть позже» (`snoozed`) уведомления не
  подавляет (#1960); журнал честен.
- **Реакции на сообщения (`chat.reaction`, #1845):** `ReactionAddedHandler` помимо
  остановки повторов срочных (C3) проверяет кэшированные настройки (`settingsForDelivery`)
  и точечное состояние участника (`memberState`) и создаёт `chat.reaction`
  (`priority = 'medium'`, `source_seq = 0n`), если у автора включён колокольчик, пуши или
  панель задач категории `reactions`, беседа не заглушена (`isMemberEffectivelyMuted` = false) и
  `following !== false`. Антиспам-дедуп в Redis (`nodus:notify:reaction-dedup:*`, TTL 10 мин,
  с ограниченным in-memory фолбэком) подавляет повторные уведомления при «мигании» реакцией
  на то же сообщение даже после снятия реакции. `NotificationsRepository.markReadBySource`
  исключает `kind <> 'chat.reaction'`, поэтому обычный `POST /read` их не гасит;
  `ReactionRemovedHandler` удаляет непрочитанное `chat.reaction` при снятии реакции
  (`starts_with` без LIKE-масок), а `ReactionsReadHandler`/`MentionsReadHandler` гасят
  соответствующие записи в журнале при `chat.reactions_read`/`chat.mentions_read`.
  В `WebPushWorker` для `chat.reaction` пропущена проверка `areaReadSeq >= source_seq`
  (реакции часто ставят на старые прочитанные сообщения), а `buildNotificationPath`
  добавляет `?message=<id>` для прямого прыжка.
- **Уведомления задач (`task-notifications.ts`, #1616)**: при `task.created` помимо `action.assignment` (ответственному) и `task.assigned` (соисполнителям) внешним решающим начального статуса (`payload.deciderIds`) уходит `action.decision` (с более высоким приоритетом при дедупе), а держателям ролевых кнопок (`payload.roleActionUserIds`) — `task.stage_action`.
- **Прочитано на любом устройстве (#771, #1624)**: `ChatMembershipReader.conversationState`
  отдаёт `lastReadSeq`/`lastReadAt`; получатель с `lastReadSeq >= seq` строку
  журнала не получает (read-before-journal: квитанция могла обогнать разбор
  `message_sent`). `MessageReadHandler` фильтрует гашение по `thread_root_id`
  (`threadRootId ? thread_root_id = X : thread_root_id IS NULL`), чтобы чтение
  ленты не гасило непрочитанные ответы треда и наоборот. Правка уведомляет
  только при `notifyReaders: true` и только прочитавших до правки (`lastReadSeq >= seq`,
  если не прочитали повторно после `editedAt`). `DispatchHandler`
  перепроверяет `read_at`/`repeats_stopped_at` перед записью ws-доставки и
  постановкой повтора; сам WS-фан-аут уже ушёл из outbox — клиент гасит
  прочитанное по `messageSeq`, snapshot несёт `messageSeq`/`sourceUpdatedAt`.
- **Задачи (#37, #378)**: `task-notifications.ts` — чистая функция над
  payload `task.*`; смены состояния — по фазам контракта (ADR-0020,
  дополнение 2): вход в «Утверждение» — постановщику «Ждёт утверждения»;
  утверждение («Утверждение» → итог «выполнена») — исполнителю «Работа
  принята»; итог «выполнена» без утверждения — постановщику «Задача
  выполнена»; «отменена» (из работы или с утверждения) — исполнителю и
  исполнителям; возврат в работу — исполнителю. Нажавший и наблюдатели
  при сменах состояния и срока не уведомляются; в `subject_title` пишется
  чистое название задачи без кода `ПП-`, при просрочке (`task.overdue`) в
  `preview` включается истёкшая дата срока (#1626); фоновый перенос
  публикации маршрута (`cause: workflow_migration`) — без уведомлений. При ручном
  добавлении наблюдателя (`task.participants_changed`, `role: 'observer'`, #440)
  добавленный получает `task.observer_added` (приоритет `low`), кроме
  нажавшего; при `silent: true` (автодобавление решающего наблюдателем,
  #433) событие молчит. Смена срока
  (`task.updated.deadlineChanged: true`, #996) — постановщику, ответственному
  и соисполнителям, кроме изменившего (наблюдатели молчат): kind
  `task.deadline_changed` «Срок изменён», priority **high** — всплывает
  отдельным личным тостом и десктопным попапом (#1416); если при изменении
  указана причина разблокировки (`lockReason`, #1416), она включается в текст
  превью. Переход задачи на стадию с условием `role_in` (где от новой роли
  требуется действие по маршруту, #1416) отправляет держателям этой стадии
  уведомление `task.stage_action` (priority **medium**, кроме нажавшего).
  Удаление задачи (`task.deleted`, #1545) — ответственному и соисполнителям
  «Задача удалена» (priority **medium**, кроме удалившего; наблюдатели
  молчат): `TaskDeletedRecordNotifyHandler` в `events/task-events.handler.ts`,
  зарегистрирован ПОСЛЕ purge-хендлера `TaskDeletedNotifyHandler` — диспетчер
  зовёт хендлеры в порядке провайдеров, старые строки источника чистятся до
  записи свежих.
- **Проекты (#1416)**: `events/project-events.handler.ts` (`ProjectStageNotifyHandler`)
  подписан на `project.stage_changed`: держателям ручного действия новой стадии
  (кроме нажавшего при ручном переходе; включая руководителя при авто-вехе
  `automation: true`) уходит `project.action_required` (priority **medium**), а
  остальному руководству при автоматической смене стадии — `project.stage_changed`
  (priority **low**).
- **Письма (#440)**: `correspondence.letter_participants_changed` в
  `events/letter-events.handler.ts` при ручном добавлении участника
  (`role: 'observer' | 'participant'`) отправляет `letter.observer_added`
  (приоритет `low`, кроме нажавшего); производные роли письма `task` (круг
  поручений) и `round` (сбор отметок) молчат.
- **Сбор отметок (#434, #1416)**: `task.press_requested` — участникам адресного
  раунда `action.press` «Нужно сдать результат»; в последовательном раунде
  (`order: 'sequential'`) на старте уведомляется только первый участник, а при
  сдаче шага — следующий по очереди. При источнике «Все сотрудники»
  (`broadcast=true`) персональных уведомлений нет (анти-спам — запрос виден в
  «Моих задачах»). `task.press_returned` — возвращённым участникам
  `task.press_returned`, даже в broadcast-раунде (действие адресное). Нажавший
  себе не уведомляется.
- **Шаги кнопок (#634)**: `workflow.step_notice` шага «Уведомить» —
  `events/workflow-step-notice.handler.ts`: строка `kind: 'step_notice'`
  каждому получателю (источник — запись шага, превью — текст), кроме
  нажавшего; журнал и `notification.dispatch_requested` в одной транзакции,
  дедуп `(event_id, user_id)`. Сообщение шага «Написать в чат» —
  `workflow.step_message`, его пишет модуль chat.
- **Правило отключилось (#448, #1110)**: `workflow.rule_disabled` →
  `events/workflow-rule-disabled.handler.ts` пишет владельцу правила строку
  `kind: 'rule_disabled'` (источник — маршрут, `source_id = workflowId`) и
  кладёт `rule_id` — по нему клиент открывает тип процесса → вкладку
  «Правила» с выбранным правилом. Владельца нет — уведомления нет.
- **Ресурсы и бронирования (#470)**: `events/resource-booking-notifications.handler.ts`
  (`ResourceBookingNotificationsHandler`) подписан на `resource.booking_created`,
  `resource.booking_updated`, `resource.booking_status_changed` и
  `resource.booking_cancelled` (источник `sourceType: 'resource_booking'`,
  `sourceId: bookingId`). Выпускает 4 вида уведомлений: `resource.booking_approval_requested`
  (приоритет **high** — ответственному, либо `approvalManagerUserIds` при отсутствии
  `ownerUserId` / пересечении правомочных для связанных контуров с fallback на
  `calendar.manage_all`; поддерживается также при переходе в `pending` на `booking_updated`
  и для серий `any_in_type`), `resource.booking_assigned_owner` (**medium** — ответственному, водителю и снятому/заменённому владельцу связанного ресурса `removedLinkedResourceOwnerIds` при `booking_updated`),
  `resource.booking_decision` (**medium** — держателю о подтверждении/отклонении с причиной)
  и `resource.booking_cancelled_by_other` (**high** — держателю/ответственному при отмене
  другим пользователем). При `hideDetails: true` тема бронирования не попадает в превью;
  для повторяющихся серий отправляется одно сводное уведомление с `occurrencesCount`.
- **Календарь и встречи (#471)**: `events/calendar-notifications.handler.ts`
  (`CalendarNotificationsHandler`) подписан на `calendar.meeting_invited`,
  `calendar.meeting_updated`, `calendar.meeting_cancelled`, `calendar.meeting_rsvp`,
  `calendar.reminder_triggered` и `calendar.resource_detached` (источник
  `sourceType: 'calendar_event'`, `sourceId: eventId`; приглашение, отмена,
  напоминание и снятие брони — приоритет **high**, правка встречи — **medium**,
  ответ участника — **low**). Напоминание о возврате длительной брони
  `resource.booking_return_due` (**medium**) обрабатывается в
  `ResourceBookingNotificationsHandler`. Приватные встречи (`visibility: 'private'`)
  и связанные с ними групповые чаты маскируются на экране блокировки Web Push через
  порт `CALENDAR_PRIVACY_READER` в `WebPushPrivacyService` (fail-closed, ADR-0064).
- **Отсутствия и согласование (#1485)**: `events/absence-notifications.handler.ts`
  (`AbsenceNotificationsHandler`) подписан на внутренние события `absence.requested`,
  `absence.requested_urgent`, `absence.approved`, `absence.rejected`, `absence.reminder`
  и `absence.deleted` (при удалении отсутствия очищает все связанные уведомления через
  `purgeBySource('absence', absenceId)`, чтобы не оставались висячие ссылки; источник
  `sourceType: 'absence'`, `sourceId: absenceId`). Выпускает 7 видов уведомлений:
  `absence.requested` (`medium`), `absence.requested_urgent` (`high`), `absence.approved` (`medium`),
  `absence.rejected` (`high`, с причиной отказа в превью), `absence.reminder_hr` (`medium`),
  `absence.reminder_urgent` (`high`) и `absence.reminder_employee` (`medium`). Клик по уведомлению
  и Web Push ведёт напрямую в `/company?view=absences&requests=inbox|mine&requestId=<id>`.
  Для приватности на экране блокировки Web Push (`web-push-payload.ts`) уведомление
  `absence.rejected` заменяет текст на нейтральный без раскрытия `decisionComment`.
- **Чистка удалённого сообщения (#267)**: `chat.message_deleted` → строки
  журнала об этом сообщении удаляются у всех получателей (любое удаление —
  надгробие/бесследно, read/unread; удалённое до прочтения физически не
  гасится watermark-ом — вечно висело бы), каждому затронутому эмитится
  `notification.read`. Страховки: list/summary не отдают строки с удалённым
  сообщением (гонка порядка событий); dispatch-хендлер пропускает доставку
  для уже удалённой строки (иначе FK-нарушение уводит событие в вечный
  ретрай); бэкфилл-миграция чистит накопленное до фикса.
- **Чистка при потере доступа и удалении сущности (AUD-011)**: исключение из
  беседы (`chat.member_removed`) убирает её уведомления (источник —
  `conversation`) только у выбывшего: у оставшихся участников строки остаются;
  событие приходит и при синхронизации состава чатов задачи, письма и канала
  проекта, обработчик идемпотентен. Полное удаление беседы владельцем или
  администратором (`chat.conversation_deleted`, #1688, #1876) чистит её уведомления у всех участников
  (`events/chat-conversation-deleted.handler.ts`). Удаление письма
  (`correspondence.letter_deleted`) убирает уведомления письма у всех
  получателей (источник — `letter`), а `LetterAccessLostHandler` очищает уведомления писем при смене конфиденциальности, ролей, снятии участников и изменении ролевых прав (`ROLE_ACCESS_CHANGED`). `ProjectAccessLostWriter` и `TaskAccessLostWriter` очищают уведомления закрытого проекта и его задач при смене видимости `open → secret`, снятии участников и переносе задачи в закрытый проект; при снятии участника из закрытого проекта уведомления его оставшихся активных задач с точечным доступом сохраняются (#1794). `CalendarAccessLostHandler` (`events/calendar-access-lost.handler.ts`, #1918) по событию `calendar.access_revoked` очищает уведомления `source_type = 'calendar_event'` у исключённых участников и при сужении видимости встречи (`isCompanyEvent: true → false` или `visibility → 'private'`). Каждому затронутому эмитится
  `notification.read`, счётчик «Требуют внимания» пересчитывается штатно. Курсор `seq` в `GET /notifications` валидируется в пределах PostgreSQL `bigint` (`≤ 9223372036854775807`), иначе возвращается `400 VALIDATION_FAILED` (#1918).
- **Доставка**: для 1 получателя и повторов срочных — `notification.dispatch_requested` → outbox → RedisStreamPublisher (`STREAM_MAXLEN = 10_000`, #1281) → gateway → комната `user:{id}` (хендлер `DispatchHandler` пишет `deliveries` и планирует повторы). Для > 1 получателя (#1278, #1281) — пакетная проверка DND (`shouldDeliverBatch`), один multi-row `recordDeliveriesBatch` в той же транзакции и компактный `notification.dispatch_batch` (`{ shared, recipients }` пачками по 200, ~5–6× экономия в `events` и Redis Stream) → `RedisStreamPublisher` → `gateway` разворачивает получателей в штатные `notification.dispatch_requested` по комнатам `user:{id}` (без 1:N нагрузки на `EventDispatcher`). Для `urgent` из пакетного пути повторы ставятся в `UrgentRepeatQueue` после коммита транзакции.
- **Повторы важного (#177, ревизия 05.10)**: BullMQ `notification-repeat`,
  интервал `NOTIFY_URGENT_REPEAT_SEC` (300) × потолок `NOTIFY_URGENT_MAX_SEC`
  (3600 = пуш каждые 5 минут в течение часа, максимум 12 повторов); повтор —
  тот же пуш (тост), строка журнала ОДНА (в центре не накапливается); стоп:
  прочтение (вход в чат/кнопка «Прочитать»), ответ, реакция или потолок —
  «увидел где угодно». При увольнении получателя (`directory.user.deactivated`)
  `UserDeactivatedUrgentRepeatHandler` в транзакции гасит все открытые urgent-строки
  (`repeats_stopped_at`) и best-effort снимает их задания из `UrgentRepeatQueue`, а
  `UrgentRepeatWorker.remind()` дополнительно проверяет активность получателя через
  `USER_PROFILE_READER` и при неактивном статусе останавливает повтор без эмита и
  перепланирования (#1786). Лимит отправителя `NOTIFY_URGENT_DAILY_LIMIT` (3) и
  потолок группы `NOTIFY_URGENT_GROUP_MAX` (20) — в chat при отправке.
- **Аналитика прочтений** (#177): кто прочитал/не прочитал за цикл повторов —
  `notifications.read_at` + журнал доставок `notification_deliveries`
  (attempt 1..12) + watermark прочтений чата (`messages.readBy`). Отдельных
  эндпоинтов нет — данные в существующих таблицах (I14).
- **Уборка**: `notification-retention` cron 04:00 — низкий старше 7 дней
  помечается прочитанным (журнал жив для фильтра «Все»; `?q=` сервера —
  до глобального поиска топбара #172). Батчами по 1000 строк (CTE с LIMIT +
  `FOR UPDATE SKIP LOCKED`, цикл до неполного батча) — без одной долгой
  транзакции с тысячами row-lock-ов поверх живых гашений.

## Фичефлаг (I10)

`notifications` (FeatureFlagGuard на контроллере; хендлеры проверяют
сервисом): off → эндпоинты NOT_FOUND, события не журнализируются, чат жив;
фронт Главной деградирует в прежнюю витрину.

## Лимиты

- Страница журнала ≤ 100 (по умолчанию 50), курсор по seq.
- Превью строки ≤ 160 символов; urgent_text — полный текст (лист).
