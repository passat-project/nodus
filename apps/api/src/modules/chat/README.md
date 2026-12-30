# Модуль chat (M6, #58)

Беседы (direct/group/project_channel/project_chat/project_node/task/letter), сообщения, треды, реакции,
закрепы, прочитанность, пересылка. REST-контур под готовый контракт UI
(`packages/contracts/src/chat/chat.schemas.ts`). Поиск бесед (`GET /chat/conversations?search=`)
классифицирует строки в `searchMatch` (`direct` — личный чат с найденным сотрудником
или совпадение названия/задачи/письма; `member` — общие группы/каналы/обсуждения,
найденные только по участию сотрудника, #1196), сортирует `direct` строго выше `member`
с keyset-курсором по `(rank, last_activity_at, id)` и исключает самого зрителя из
участников чужих бесед. Realtime — WS-gateway (#104,
M13): ДОМЕННЫЕ события (все модули, #100) публикуются в Redis Stream
`nodus:domain:events` издателем `core/events/redis-stream-publisher`
(опрос outbox по монотонному `events.seq`, метка fanout_at); клиент применяет
события локально в кэш без рефеча, когда payload несёт полный DTO и
непрерывность проверяема (`message_sent`, #243 — эхо своей отправки заменяет
темп по clientMessageId), остальное — инвалидации. Модуль за фичефлагом
`chat` (I10).

Витрина беседы (#211, `vault/`; ревизия владельца 05.10 — модель Telegram) и сквозная медиа-галерея (#1465):
серверные списки панели «О чате» по категориям image|video|audio|document|link
— `GET /chat/conversations/:id/attachments?type=…` (курсорная пагинация ≤100,
keyset `(seq DESC, sort_order|position ASC)`), двунаправленная сквозная галерея
фото и видео `GET /chat/conversations/:id/attachments/gallery?kind=media|image|video&scope=all|root|thread&aroundAttachmentId=…|cursor=…&direction=older|newer`
(хронология `ASC` по денормализованному partial-индексу `message_attachments(conversation_id, message_seq, sort_order)`, заполняемому атомарно в `claimAttachments`/`copyAttachments`/`syncMessageAttachments`; доступ выровнен с `MessagesService.list` — участник, решающий задачи #433 или читатель «Ленты» проекта #456, нечленам 404; флаг `canForward` отражает членство)
и счётчики категорий `GET …/attachments/counts` (O(1) из stats; в списке
счётчики тоже едут в каждом ответе). Классификация — `vaultKindOf`:
kind='image' → image, файлы — по mime (video/_|audio/_), остальное —
document; storage-kind вложений не меняется. `?threadRootId` — скоуп треда
(задел #42; в панели скоуп-тоггла нет — витрина всегда вся беседа). Ссылки —
write-time проекция `message_links` (извлечение `messages/link-extractor.ts`
при отправке/правке в той же транзакции, срез хвостовой пунктуации;
надгробие/бесследие чистит строки). Счётчики — денормализация
`conversation_vault_stats` (image/video/audio/document/link; стикеры НЕ
считаются), Δ-обслуживание в тех же транзакциях состава
(send/edit/delete/batch-delete/forward — `applyMessageSent/Edited/Deleted`),
statement-level upsert-инкремент по PK беседы (модель Telegram
getSearchCounters / Битрикс24: чтение O(1); row-триггеры — анти-паттерн,
Exa-research 04.10); скоуп треда считается на лету (объём треда мал).
Инвариант stats == COUNT(живых) — integration-тест (chat-vault.integration);
стартовый полный пересчёт — миграции vault_backfill и
vault_video_audio_counts (идемпотентны).
Источники «Избранного» (Ф3, реф Telegram Saved):
`GET /chat/favorites/sources` — чаты, откуда прилетали звёзды (аватар-мета,
count, MAX(favoritedAt)) и псевдоисточник «Записи» (свои живые сообщения чата
«Избранное»); только закладки бесед, где владелец участник (приватность
списка); счётчики категорий — тот же эндпоинт vault counts (единый путь).
Новый файл → событие НЕ плодим: клиент рефечит по `chat.message_*`
/ `chat.favorite_*` (WS-инвалидации).

Обратные ссылки (`backlinks/`, #1395): write-time проекция `message_entity_mentions`
(прямые `portal://<kind>/<id>` и вставленные URL `?cards=<kind>:<id>` на задачи,
письма, проекты и папки структуры) обновляется синхронно в 4 транзакциях состава
(`send`, `edit`, `delete`/`batchDelete`, `forward`) с `created_at = message.createdAt`
и эмитом `chat.backlinks_changed` (gateway доставляет строго в `user`-комнаты
участников `conversationId`). Чтение `GET /chat/backlinks/count` и
`GET /chat/backlinks` защищено двойным замком приватности: (1) проверка фичефлага
и видимости целевой сущности (404 без оракула) и (2) SQL pre-filter по
`CHAT_MEMBERSHIP_READER.readableConversationIds` зрителя (личные и закрытые чаты
невидимы посторонним). Исторический бэкфилл: `pnpm --filter @nodus/api backlinks:backfill`.

Порт чатов встреч календаря (`ports/meeting-chat.{port,provider}.ts`, `ChatMeetingPortsModule`, #471):
экспортирует `MEETING_CHAT_PORT` для модуля `calendar` (`POST /calendar/events/:id/chat`) —
создаёт один общий закрытый групповой чат на серию встреч с атомарной привязкой `conversation_id`
до отправки первого сообщения-ссылки (маскировка Web Push для приватных встреч) и синхронизацией
участников при повторных открытиях.

Избранное (#171, `favorites/`; ревизия 04.10): личные закладки-ссылки на
сообщения («закладка, не копия» — контент живёт в оригинале, правки
отражаются, удаление оригинала гасит закладку у всех владельцев — каскад
#215). Таблица `favorites`
(PK user×message = идемпотентность звезды; labels JSONB — ЛИЧНЫЕ
эмодзи-метки-реакции `["🔑","📌"]`, модель Telegram Premium, НЕ справочник;
колонка note осталась исторически — контракт её не отдаёт). Эндпоинты
`/api/v1/chat/favorites`: `GET` (карточки, keyset `(created_at, message_id)`
по моменту закладки — без якоря-строки: закладку-якорь мог погасить каскад;
фильтры conversationId/label/q — label/q через RAW jsonb_path/ILIKE, т.к.
Prisma-фильтры их не выражают), `GET /labels` (DISTINCT эмодзи для чипов
поиска), `POST {messageIds 1..100}` (порядок массива = порядок цепочки в
«Избранном», createdAt=now+i; только живые сообщения бесед-участий
владельца, чужие/несуществующие/удалённые (надгробие, бесследно) молча
пропускаются; новая звезда — АКТИВНОСТЬ
«Избранного»: беседа find-or-create + touchLastMessageAt → всплывает
в списке, клиент рефечит его по favorite_added, #215; идемпотентный
повер активности не трогает), `PATCH /:messageId {labels}`
(личные метки, весь состав массивом, ≤20), `DELETE /:messageId`
(незвёздное — тихо). Приватность: выдача только карточек бесед, где
владелец ВСЁ ЕЩЁ участник (relation filter/RAW EXISTS — закладка
исключённого перестаёт выдаваться). События
`chat.favorite_added/removed/updated` — outbox в той же tx, gateway шлёт
ТОЛЬКО в user-комнату владельца (личное состояние, как прочитанность).
Карточка (favorite-card.mapper): подпись источника — title группы/канала,
имя собеседника direct; task/letter — null (фронт подставит i18n-строку).

#100: отправка несёт `urgent` («важное сообщение»: лимит
`NOTIFY_URGENT_DAILY_LIMIT`/сутки отправителя, группы ≤
`NOTIFY_URGENT_GROUP_MAX` — проверка в send-urgent.policy, I8) и снапшот
`mentionedUserIds` (упоминания — токены `@[текст](user:id)`, фиксируются
при отправке, пересчитываются правкой, #176);
payload `chat.message_sent` отдаёт оба поля модулю notifications (I3). Состав
бесед с mute-флагами читается чужими модулями через read-порт
`CHAT_MEMBERSHIP_READER` (ADR-0012, chat-ports.module); живость сообщений
(мягкое удаление, #267) — read-порт `CHAT_MESSAGE_LIVENESS` (SQL-предикат
живости для pack-time фильтра журнала уведомлений); скоупы эпизодов и тредов
для векторной индексации `search_chunks` (#1269) — read-порт `CHAT_EPISODE_READER`
(проверяет конфиденциальность/удаление родительских писем и задач по ADR-0050);
непрочитанные сообщения чатов задач для карточек, списков и режима «Требует внимания»
(`mode=my_unread`, #2028, #2068) — read-методы `taskUnreadBuckets(taskIds, userId, tx)`
(`queryTaskUnreadBuckets` через `UNREAD_BUCKETS_LATERAL`), `taskUnreadCounts(taskIds, userId, tx)` и
`unreadTaskIds(userId, tx)` порта `CHAT_MESSAGE_ACCESS` (учитывают живые несистемные
сообщения ленты и наблюдаемых тредов, кроме своих; отметка «Посмотреть позже» счётчик
не подавляет, #1960), а события
`chat.message_sent` и `chat.message_read` для бесед `type='task'` несут `taskId`
для мгновенного обновления счётчиков на фронтенде без F5.

#177 (ревизия модели 05.10): молния — простой тоггл `urgent` (подтверждение
ознакомления выпилено решением владельца); непрочитавшим модуль notifications
повторяет пуш каждые 5 минут до часа. Остаток лимита для бейджа зарядов
молнии — `GET /chat/urgent/policy` (`urgent-policy.controller.ts` →
`UrgentPolicy`: remaining/limit/resetAt — скользящие сутки, старейшая
отправка + 24ч — и groupMax).

**Синхронный гейт доступа чатов задач и проектных бесед (#1714, #1916, #1961, #2038):** все чтения и мутации в беседах `type = 'task'` — сообщения, удаление, квитанции, треды (`thread-watch`), закрепы, реакции, пересылки, медиа-витрина (`vault`), опросы (`polls`, экспорт), голосовые (`voice`) (`messages/task-conversation-access.helper.ts`, `conversations/project-feed-access.helper.ts`, `conversations/conversation-read-access.helper.ts`), а также проверка доступа к вложениям (`file-access/chat-file-access.provider.ts`, fail-closed) — синхронно перепроверяют актуальную видимость задач через точечный и батчевый `TASK_CHAT_READER.canView` / `canViewMany` (без 5-секундного кэша проектов), закрывая окно между отзывом участия в закрытом проекте и доставкой outbox. Аналогично для проектных бесед (`project_chat`, `project_channel`, `project_node`, `messages/project-conversation-access.helper.ts`, `file-access/chat-file-access.provider.ts`, `access/project-channel-file-access.ts`, fail-closed) все пути чтения, отправки, правки, удаления, закрепов, реакций, пересылки, тредов, опросов, настроек беседы, голосовых и доступа к файлам синхронно проверяют `PROJECT_CHAT_READER.canView` до транзакции, мгновенно закрывая доступ исключённого участника закрытого проекта без ожидания outbox. Любой пользователь, видящий задачу через единую `visibleTasksWhere` (админ, руководитель отдела, коллега с `task.view_department`, зритель открытого проекта, решающий #433), получает тихий read-only доступ к её беседе без членства и без квитанций прочтения (`resolveConversationReadAccess` / `TaskChatService.openForUser`); для открытых неконфиденциальных задач (вне чужих секретных проектов) включён `canJoin: true` — отправка первого сообщения вызывает `POST /join` и добавляет пользователя наблюдателем. Посторонним и для конфиденциальных задач — 404. Прямые беседы (`findOrCreateDirect`) нормализуют `userId`/`peerId` к lowercase до сравнения пары `(user_min <= user_max)`.

**Системные сообщения (`system/`, #733, #313, #495, #1676, #1848):** единый вид `kind = 'system'` со
структурированным JSONB `payload` (`SystemBlock` в `@nodus/contracts`, 19 событий включая
`task_files_changed` с пачками `files[]`, `task_result_set` с `resultId`, очищенным `excerpt` до 240 символов,
`targetMessageId` для перехода к сообщению-источнику и прямыми `files[]`, и `task_deadline_soon` для напоминания за 1 рабочий день + исторический режим `legacy` при `payload = null`)
и централизованной записью через `SystemMessageService` (для `task.attachment_added` —
`upsertTaskFilesBatch` с `pg_advisory_xact_lock`, окном склейки 10 мин, тихим
`chat.message_edited { silent: true }` без уведомлений; батч-гидратация свежих подписанных URL для `files[]`
в `MessageDtoMapper.toDtos` и `toFreshDto` покрывает `task_files_changed` и `task_result_set`). Обслуживаются 4
профильных обработчика outbox (`GroupSystemMessagesHandler`,
`TaskSystemMessagesHandler`, `LetterSystemMessagesHandler`,
`ProjectSystemMessagesHandler`): групповые чаты и каналы без проекта, задачи,
письма, общий чат проекта (`project_chat`, без записи в `project_channel`) и
уже существующие ленивые чаты папок (`project_node` без создания пустых бесед).
Для чисто системных акторов используется сентинел `CHAT_SYSTEM_AUTHOR_ID`.
Инварианты: идемпотентность `client_message_id = 'sys:<eventId>[:suffix]'`,
**0 уведомлений** в колокольчике/Web Push (`MessageSentHandler`), **0 непрочитанных**
в `UNREAD_BUCKETS_LATERAL` и `ProjectFeedRepository` (без `touchLastMessageAt`,
без `revealHidden`, без `vault`), исключение из `tasks.comments_count`
(`MessageAccessProvider.taskDiscussion`), векторных эпизодов ИИ
(`chat-episode-reader.helpers`) и полнотекстового поиска (`message-search-source`),
а также серверные гварды 403/пропуска на правку, удаление, пересылку, закрепление,
реакции, избранное и ответ.

#720 (ADR-0063): форматированный текст сообщений — колонка `messages.text_format`
(`'plain'` по умолчанию в БД для обратной совместимости со старыми инженерными
сообщениями, `'markdown'` для новых сообщений из визуального композера и ответов
ИИ-ассистента). Хранится безопасный расширенный GFM Markdown (`++подчёркивание++`,
`{c:tone}…{/c}`, `{bg:tone}…{/bg}` на закрытом белом списке 7 семантических тонов);
превью ответов (`reply-snapshot`), пуш-уведомления (`notification-builders`),
поисковый индекс (`message-search-source.provider`) и извлечение ссылок
(`link-extractor`, Markdown-ссылки `[label](url)` и автолинки без кода)
используют общие утилиты `@nodus/contracts` (`stripRichTextToPlain` /
`extractHttpUrlsFromText`).

**Якоря непросмотренных реакций и непрочитанных упоминаний (#1845):** таблица
`unread_message_reactions` (`UNIQUE (message_id, reactor_id, emoji)`, составной индекс
`(recipient_id, conversation_id, message_seq)`) и поле `conversation_members.mentions_read_seq`
обслуживаются `UnreadAnchorsRepository`/`UnreadAnchorsService`/`UnreadAnchorsController`
(`GET /chat/conversations/:id/unread-anchors`, `POST .../reactions/read`, `POST .../mentions/read`).
В `LIST_SELECT` добавлен `UNREAD_REACTIONS_LATERAL` (`unreadReactionsCount`) и
`unread_mentions` в `UNREAD_BUCKETS_LATERAL` (`unreadMentionsCount`, возвращается также из
`POST /read` и в личном `chat.message_read`); `ThreadWatchService` отдаёт `unreadReactionsCount`
по каждому треду. При удалении сообщения (`MessagesDeleteService`) и исключении участника
(`ConversationMembersRepository.removeMember`) строки `unread_message_reactions` очищаются
в той же транзакции. Личные события `chat.reactions_read` и `chat.mentions_read` доставляются
gateway строго в `user:{userId}`, а `chat.reaction_added`/`chat.reaction_removed` вырезают
`messagePreview` и передают `unreadReactionsCount` только автору исходного сообщения (после
проверки его членства в `MembershipStore`).

## Ключевые решения (почему так)

- **Порядок `seq` per-conversation**: значение выделяет `UPDATE conversations
SET last_seq = last_seq + n RETURNING` в транзакции отправки — лок строки
  сериализует вставки беседы, порядок seq == порядок коммита. Глобальный
  bigserial так не может: значение выдаётся до коммита, и курсорная выдача
  «всё после N» теряет поздно-коммитящиеся строки с меньшим seq (PostgreSQL
  docs: sequences non-transactional; подтверждено исследованием #58). Гэпы
  возможны (откат транзакции) — курсору достаточно монотонности. Порядок
  приёма параллельных POST != порядку кликов пользователя, поэтому клиент
  сериализует отправки очередью по беседе, а DTO несёт `clientMessageId`
  (= Idempotency-Key) — связка оптимистичного темпа с серверной записью
  (#243: WS-эхо заменяет темп на месте, рефечи отличают летящие отправки).
- **Идемпотентность отправки — двойная**: Redis-интерсептор (ADR-0005) +
  `UNIQUE (author_id, client_message_id)` в БД; `client_message_id` = значение
  заголовка `Idempotency-Key` (api-client ставит uuid на каждый POST),
  у копий пересылки — суффикс `:c`/`:i`. Crash-окно между реплеем и фиксацией
  закрывает БД (ON CONFLICT DO NOTHING → SELECT существующей); пересылка —
  replay блока по ключам `:c`/`:0..n` (уже зафиксированные копии отдаются
  тем же ответом без побочных эффектов; ключ в другой беседе — 409).
- **Просматриваемость — два курсора (#102 раунд 2, #971, #2021: просмотр =
  ВИДИМОСТЬ вьюпортом всей строки; раунд 3: низ строки виден = просмотрено)**:
  корневые сообщения ленты (`thread_root_id IS NULL`) во всех типах бесед считаются
  строго по курсору ленты `last_feed_read_seq` / `last_feed_read_at`, а ответы
  в тредах (`thread_root_id IS NOT NULL`) — по `thread_participants.last_read_seq`
  (`UNREAD_BUCKETS_LATERAL` через `UNION ALL` 3 индексируемых веток с short-circuit
  по `c.last_seq` / `c.last_edit_notified_at`, #2021), чтобы чтение треда в `group`-чате
  не обнуляло непрочитанную ленту и не оставляло «залипших» уведомлений.
  **Режимы тишины беседы (`conversation_members.muted`, `muted_until`, `mute_mode`, #2021):**
  `EFFECTIVE_MUTED_SQL` (`muted = true OR muted_until > now()`) поддерживает постоянную и
  временную тишину (`1ч`, `до завтра`), а `mute_mode = 'sound_only'` отключает только звук
  всплывающих уведомлений; `@упоминания` (`@user`/`@all`), прямые ответы (`reply_to_id` на
  сообщение пользователя в этой же беседе) и ⚡ `urgent` пробивают тишину беседы.
  `conversation_members.last_read_seq` (GREATEST, не откатывается) +
  `last_read_at` — общий watermark активности; обычные ответы в
  наблюдаемых тредах без `@упоминания` и прямого ответа `reply_to_id` на своё
  сообщение идут в серый бакет `normal`, а не красный `important` (#1677). Курсор двигают ТОЛЬКО
  квитанции `POST /read`; выдача ленты его не трогает; квитанция клампится
  к `conversations.last_seq`, повтор/отставшая — тихие. **«Увидел где
  угодно = просмотрено»**: квитанция из треда (`threadRootId` в теле)
  двигает watermark БЕСЕДЫ И watermark ТРЭДА наблюдателя (точка «есть
  новые» на посте). **Квитанции «Просмотрено» живут по области чтения
  (#971)**: сообщения ленты/посты канала считаются по курсору ЛЕНТЫ
  `last_feed_read_seq/last_feed_read_at` (двигает только квитанция без
  `threadRootId`), ответы треда — по `thread_reads.last_read_seq/last_read_at`
  (пишется любому участнику беседы, открывшему тред; наблюдателем он от этого
  не становится; чтение фильтруется по действующим `conversation_members`, а при
  исключении участника его строки `thread_participants` и `thread_reads` удаляются
  в едином порядке блокировок `conversation_members → thread_participants → thread_reads`,
  а `readConversation` сериализуется по `conversation_members ... FOR UPDATE`, #1516).
  Чтение обсуждения не делает сотрудника просмотревшим ленту
  канала и наоборот. Квитанция треда клампится к `MAX(seq)` ответов треда;
  в пустой беседе/треде (`target = 0`) курсоры не двигаются; догон правок
  ограничен `msg.seq <= target`, `NOT msg.obliterated` (partial-индекс) и областью
  чтения, событие `chat.message_read` несёт точное БД-время `last_read_at`, а
  при первом чужом прочтении последнего живого несистемного корневого сообщения
  — служебное `notifyAuthorId` (только если автор всё ещё в `conversation_members`,
  gateway доставляет ему событие в `user:<author>` вне `conv:<id>` и вырезает поле
  до отправки клиенту, #1880). **readAt/readBy**:
  readAt — момент ПЕРВОГО просмотревшего (min; в direct он единственный;
  для одиночной беседы «Избранное» задаётся явным флагом `soloConversation`,
  никогда не срабатывает на пустом `thread_reads` треда, #1516);
  `readBy: UserRef[]` — в личных беседах (`direct`) просмотревшие СВОИХ живых
  несистемных сообщений; во всех групповых беседах, каналах, тредах, задачах и
  письмах — единый для всех участников список просмотревших любого живого
  несистемного сообщения (все прочитавшие, кроме автора сообщения, включая
  самого зрителя; предсортировка курсоров один раз на беседу/тред
  `(lastReadAt ASC, userId ASC)`, для `lastMessage` списка бесед в
  `ConversationItemMapper` передаётся `skipReadBy: true`, #1569); у удалённых
  и системных — пустой;
  правка исключает просмотревшего до пересмотра; считаются выводно из
  курсоров своей области. **`myLastReadSeq` в conversationListItem** — якорь «открыть
  на первом непрочитанном» (seq > myLastReadSeq). `seq` в DTO — источник
  upToSeq квитанций клиента.
- **Треды — наблюдатели (раунд 3 + #1072)**: уведомление и счётчик трэда — только
  наблюдателям; наблюдатель = автор поста (С ПУБЛИКАЦИИ — строка участия
  создаётся отправкой корневого поста канала и пересылкой-копией в ленту
  канала; бэкфилл-миграция закрыл старые посты, watermark = max seq живых
  ответов — тихо) |
  ответивший (свой ответ = «видел тред до сюда»: watermark трэда доходит
  до seq ответа — прежние чужие ответы не вспыхивают непрочитанными) |
  кнопка «Следить» (toggle; при подписке watermark = текущий max seq ответов треда, #1677) |
  @упомянутый (при добавлении из сообщения со `seq` watermark = `seq - 1`, чтобы старые ответы не вспыхивали, #1677). @упоминания (#176, #440): inline-токены
  `@[текст](user:uuid)` (модель Slack, грамматика/парсер —
  `@nodus/contracts` mention-tokens, один источник для api/web/моков; на
  клиенте пикер открывается по триггеру `+` наравне с `@`, кроме чисел
  вроде `+375`, `apps/web/src/shared/chat/composer-mentions.ts`; токен
  «Все» `@[Все](user:all)` #224/#1753 резолвится во ВСЕХ активных участников
  кроме автора без потолка 200 (в системных беседах компании состав может
  превышать 200; чтение идёт через обязательный `listMembers`; приоритет уведомления
  chat.mention=high поднимает обычное сообщение групповой беседы);
  резолвер `messages/mentions.ts` → упомянутые = АКТИВНЫЕ УЧАСТНИКИ беседы
  ∩ ≠ автор (канон Slack: не-участник и деактивированный — чип-ссылка без
  пинга; фильтр участников — listMembersPage(searchUserIds), курсор
  `listMembersPage` использует `>` под `ORDER BY ... ASC` и передаёт `joinedAt`
  с микросекундами (`to_char(..., 'US')`, проверка `z.iso.datetime()`), #1753;
  наблюдатели из `@упоминаний` пишутся одним батчем `upsertMany` (`unnest`); активность —
  `USER_PROFILE_READER.filterActiveUserIds`, расширение порта ADR-0012);
  резолв ДО транзакции отправки/правки (repro chat-reliability); правка
  пересчитывает снапшот и добавляет новых упомянутых в наблюдатели.
  Дифф при правке (#239): payload `chat.message_edited` несёт
  `mentionedUserIds` (новая версия) + `previousMentionedUserIds`
  (НАКОПИТЕЛЬНОЕ `ever_mentioned_user_ids` за всю историю сообщения) —
  notifications даёт ВПЕРВЫЕ упомянутым chat.mention (high), остальным —
  прежний chat.message_edited (low); убрали-вернули того же (даже через
  правки) — не дёргается. `everMentionedUserIds` (`everMentionedFromMatches`,
  #440) хранит сентинел `all` и только реально уведомлённых участников
  (`mentionMatches`) — упомянутый не-участник туда не попадает. Отправка
  сеет ever по `everMentionedFromMatches`, правка пишет union;
  backfill миграции: ever = текущий снапшот. Правка ответа в обсуждении несёт
  `threadRootId` (#974): notifications шлёт её только наблюдателям треда
  (плюс новые @упомянутые) и ставит якорь треда — клик открывает обсуждение;
  правка сообщения ленты — всем членам беседы, как раньше. Модератор портала удаляет чужое
  только будучи УЧАСТНИКОМ беседы (модель видимости: лента читается членами).
  Пересылка (#239): упоминания СОПРОВОДИТЕЛЬНОГО комментария резолвятся
  (снапшот/наблюдатели/уведомление); копии пересланных сообщений чужие
  упоминания не пингуют (канон Telegram).
  Состояния —
  `GET /conversations/:id/threads/state` (наблюдаемые трэды + unreadCount
  чужих ответов выше watermark).
- **message_sent несёт полный DTO (раунд 3, «буря рефечей»)**: payload
  события включает собранный в транзакции отправки DTO нового сообщения
  (`toFreshDto`: вложения из claimAttachments, профили по соединению tx,
  readAt по курсорам участников — без лишних запросов) — живые клиенты
  применяют событие локально по seq (канон Telegram); дыра/правка/удаление
  — рефеч. События batch-delete/forward остаются по одному на сообщение —
  клиентский коалесцинг поглощает пачку одним окном.
- **Удаление — правило следа «по ответам» (#163, вердикт владельца 30.09)**:
  есть живые ответы (`reply_to_id`/посты треда, `deleted_at IS NULL`) →
  надгробие «Сообщение удалено» (якорь цепочки); нет — `obliterated=true`
  (бесследно) независимо от прочтений. Оба: исключение из выдач у
  obliterated, но строка/seq остаются (непрерывность курсоров, ссылки
  тредов/цитат/пинов, аудит), авто-unpin + `deleted:true` в замороженных
  цитатах ответов. **Каскад**: удаление ответа коллапсирует
  надгробие-якорь (родитель/корень треда) без оставшихся живых ответов —
  атомарное условие в UPDATE + своё событие, в той же транзакции.
  **Модерация #245**: чужое сообщение удаляют админ/владелец беседы и
  глобальный модератор портала (право `chat.moderate`, роль `moderator` в
  сиде) — только в `group`/`project_channel`/`project_chat`/`project_node`; проверка в транзакции
  (`messages-delete.policy.ts`), чужое удаление — детальная аудит-запись
  `chat.message_moderated_delete` поверх route-аудита. След — тот же #163,
  второй механики нет.
  **Исключение #215**: беседа с собой («Избранное», единственный участник =
  автор) — всегда `obliterated=true` (личный чат, следов не нужно);
  удаление оригинала в ЛЮБОЙ беседе гасит строки `favorites` этого
  сообщения у всех владельцев (`deleteByMessage`, RETURNING) + событие
  `FAVORITE_REMOVED` в user-комнату каждого — карточка-призрак не висит
  в витрине надгробием; списки избранного дополнительно фильтруют
  `deleted_at IS NULL AND obliterated = false` (страховка).
- **Цитата-ответ — замороженный снапшот** (`reply_snapshot` JSONB: authorId,
  text≤160, quoteText≤160, attachmentKind): правка оригинала не меняет цитату
  (вердикт 24.09), удаление — помечает deleted (сильнее заморозки). Оригинал
  для снапшота ищется ТОЛЬКО в своей беседе (иначе утечка чужого текста);
  не найден — отправка 404 (#344: раньше `reply_to_id` на чужое сообщение
  сохранялся и маппер раскрывал автора/состояние оригинала), а при чтении
  оригинал засчитывается только из той же беседы (legacy-ссылки — как
  «исчез бесследно»). Частичная цитата (`quoteText`) обязана быть фрагментом ОТОБРАЖАЕМОГО текста оригинала (пробелы нормализуются, токены упоминаний → подписи — `canonicalQuote`; выделение через ссылку на сущность, скрытую карточкой, не засчитывается); хранится сверенная каноническая форма (без токенов и невидимых символов), несовпавшая — отбрасывается, ответ на всё сообщение (#346: раньше автор ответа мог приписать коллеге чужие слова или упоминание).
  Маппер различает исход удаления (#163): `ReplyPreview.obliterated` —
  оригинал исчез бесследно (цитата некликабельна); надгробие — цитата
  кликабельна и ведёт к пузырю «Сообщение удалено».
- **Права — роли + матрица** (`conversations.permissions` JSONB, дефолты в
  contracts): `post` ограждает только корневые сообщения ленты; ответы в
  тредах открыты всем участникам (модель канала новостей: постят избранные,
  обсуждают все). Проверки в сервисах (членство/роль — данные, не request-
  scope), нечлен → 404 (не раскрываем существование).
- **Профили участников** — read-порт `USER_PROFILE_READER` (ADR-0012): таблица
  users из чата не читается (I3/I6).
- **Системные беседы компании (`company_general` и `company_news`, #1590)** —
  отдельный маркер `conversations.system_key` (`'company_general'` — общий
  групповой чат «Общий чат», `'company_news'` — общекорпоративный канал
  «Новости компании» с `type=project_channel, project_id=null, post=admin`).
  Состав обеих бесед ведёт `CompanyChatsService` + `CompanyChatsRepository`:
  автосинхронизация со всеми действующими (`status = 'active'`) сотрудниками
  без лимита в 200 человек; роль `owner` выдаётся только действующему
  администратору портала (`roles.code = 'admin'`, рядовой сотрудник владельцем
  не становится); ручное добавление/исключение участников, переименование и
  смена аватара запрещены гвардом по `systemKey` (`400 VALIDATION_FAILED`,
  включая `action === 'changeInfo'`). При `USER_CREATED` (если сразу активен)
  и `USER_ACTIVATED` сотрудник добавляется в обе беседы с курсорами на
  текущем `last_seq` (и `last_read_at`/`last_feed_read_at = now()`), а в той же
  транзакции под локом `FOR UPDATE` в «Общий чат» (и только в него) пишется
  тихое системное сообщение `company_member_joined` (`unread_quiet` —
  серая точка в списке и `unreadSummary` без пушей и колокольчика; агрегаты
  `unreadSummary`, `projectListAggregates`, `spaceSummary` и `noProjectAggregate`
  исключают `unread_quiet` у закрытых задач/писем `entity_closed = true` через
  `NOT_CLOSED_ENTITY_QUIET_SQL`, чтобы скрытые по #1511 тихие переходы не
  зажигали фантомную серую точку); при
  `USER_DEACTIVATED` / `USER_DELETED` сотрудник исключается тихо без
  системного лога. Обычный
  ручной канал БЕЗ проекта (`systemKey = null`, «Новости компании» не он)
  продолжает добавлять/исключать участников по матрице прав («Добавление
  участников» / «Исключение участников», AUD-003, #866). Состав канала с
  проектом по-прежнему ведёт `ProjectChatService` (ручные правки запрещены
  гвардом по `projectId`; состав перечитывается после `FOR UPDATE` беседы
  соединением самой транзакции, #252/AUD-022); пересылка корневых сообщений
  в канал с проектом проверяет `projectChat.canPost`.

## Эндпоинты (`/api/v1/chat`, все за Bearer + флагом `chat`)

Поиск бесед (`GET /conversations?search=`) также находит свою беседу «Избранное» по отображаемому названию (`ui.chat.notes`, регистр не важен, по подстроке) как `direct` (#1800).

| Маршрут                                                                                | Назначение                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /conversations`                                                                   | Список бесед юзера: `?cursor=&limit=&search=&unreadOnly=` — поиск серверный по названию И участникам, `unreadOnly=true` отбирает беседы с любым непрочитанным (`urgent`, `important`, `normal`, `quiet` по `UNREAD_BUCKETS_LATERAL`), названия чатов задач/писем ищутся у владельцев (`TaskChatReader.searchIds`/`LetterChatReader.searchIds` → `task_id`/`letter_id`, без кросс-модульного чтения, #956); keyset `(last_activity_at DESC NULLS LAST, id)` — та же ось, что `lastActivityAt` в выдаче («Избранное» — GREATEST с последней звездой, каналы `project_channel` — GREATEST с последним живым несистемным ответом наблюдаемых тредов `thread_participants`, `ACTIVITY_EXPR`, #1955; то же правило действует для `ProjectSpaceRepository.projectListAggregates`/`projectLastPreviews`); LATERAL lastMessage+unread одним запросом; пустые `direct` (0 живых несистемных сообщений и нет черновика, кроме «Избранного» и системных бесед компании) скрыты из списка, в поиске доступны (#1595) |
| `GET /conversations/:id/threads`                                                       | Список обсуждений канала (`?scope=mine\|all&cursor=&limit=`, #1955): треды с `repliesCount > 0`, отсортированные по `last_reply_seq DESC` (keyset-курсор по `seq`), доступ по `resolveConversationReadAccess` и `assertConversationVisibleForAi`; режим `mine` — только треды из `thread_participants` пользователя, `all` — все обсуждения канала                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /conversations/unread-summary`                                                    | Точная сводка непрочитанных по 2 рабочим потокам без пересечений (`{chats, projects, total}` × `{urgent, important, normal, quiet}`, `chats + projects === total`, #1510) — единый `UNREAD_BUCKETS_LATERAL`, hidden исключены, отметка «Посмотреть позже» счётчики не подавляет (#1960), треды канала считаются по `last_feed_read_seq` / `tp.last_read_seq` (#1511)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /conversations/:id`                                                               | Карточка одной беседы (участник, решающий задачи или участник проекта в режиме `readOnly` из общей «Ленты», #456)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /conversations/:id/follow`                                                       | Переключение подписки «Следить» (`following`) для чата папки `project_node` (#456); на остальных типах — 400                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /conversations/:id/join`                                                         | Присоединение участника проекта наблюдателем к открытой неконфиденциальной задаче/письму из «Ленты» с синхронным `TaskChatService.sync`/`LetterChatService.sync` (`unmuteUserId`, #456)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /conversations/by-project/:projectId/chat`                                        | Find-or-create общего чата проекта (`project_chat`, синхронизация состава под `FOR UPDATE`, #456)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /conversations/by-project/:projectId/nodes/:nodeId`                               | Ленивый чат папки (`project_node`): возвращает `{ conversation: null, node }`, если сообщений не было (#456)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /conversations/by-project/:projectId/nodes/:nodeId/messages`                     | Атомарное создание `project_node` + отправка 1-го сообщения под `lockNodeStructureForChat` (`following=true` автору и @упомянутым, #456)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /projects` · `PATCH /projects/:projectId`                                         | Список проектов вкладки «Проекты» + закреплённая первой сверху виртуальная строка `no-project` («Другие задачи и письма» для внепроектных и наблюдательских задач/писем; автоскрытие завершённых по `hasActionableUnread`, `includeClosed`, `search`, `unreadOnly`, сортировка `no_project → pinned → urgent → important → normal → quiet/read`) и `pinned`/`muted` по всем беседам пользователя в проекте с WS `chat.user_state_changed` (#456, #1510, #1511, #1761)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /projects/:projectId/space-summary` · `GET /projects/:projectId/conversations`    | Сводка вкладок «Задачи»/«Письма», числа участников и флагов `pinned`/`muted` + приоритетная выдача задач/писем внутри проекта или `no-project` (`kind=task\|letter`, `search`, `includeClosed`, `unreadOnly`, без раскрытия секретных проектов в `no-project`, #1510)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /projects/:projectId/attachments/counts` · `GET /projects/:projectId/attachments` | Агрегированная витрина вложений и ссылок панели «О проекте» по всем доступным пользователю веткам проекта с подписью источника (`sourceLabel`) и изоляцией конфиденциальных сущностей (#1510)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /projects/:projectId/feed` · `GET /projects/:projectId/nodes-summary`             | Общая «Лента» проекта или `no-project` (`ASC`, keyset `(at, id)`, ≤ 2 превью на ветку, строгая изоляция конфиденциальных сущностей) и сводка живых папок для дерева вкладки «Папки» (#456, #1510)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /conversations`                                                                  | Группа/канал: создатель owner, memberIds (дедуп, без создателя, неизвестные отбрасываются), частичная матрица прав                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /conversations/direct/:userId`                                                   | Find-or-create (вкл. «Заметки» с собой): 200 существующая / 201 созданная; 404 нет юзера; новая — только с действующим (с уволенным — лишь существующая, #343)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PATCH /conversations/:id`                                                             | Персональные pinned/muted/snoozed/hidden (hidden раскрывается активностью — `revealHidden` в send/forward, #103). Отметка `snoozed: true` на беседе с непрочитанными → `409 CHAT_SNOOZE_UNREAD`; счётчики/уведомления она не подавляет и снимается при прочтении, `snoozed: false` возвращает состояние (#1960)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PATCH /conversations/:id/info`                                                        | Переименование `{title}` (группы/каналы; право changeInfo, #186); событие conversation_updated обновляет название у всех участников                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /conversations/:id/avatar`                                                       | Аватар беседы: multipart (`size` ДО файла; право changeInfo, #186) — серверная квадратизация (порт AVATAR_PROCESSOR, files: sharp WebP ≤640 по меньшей стороне) → `avatar_file_id`; событие conversation_updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE /conversations/:id/avatar`                                                     | Убрать аватар (заглушка из инициалов; право changeInfo, #186)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /conversations/:id/members`                                                       | Участники с ролями `?cursor=&limit=&search=` (член беседы; поиск по displayName через read-порт; сортировка владелец→модераторы→участники, #186)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /conversations/:id/members`                                                      | Добавить `{userIds}` (право addMembers — дефолт любой участник; только группы/каналы без `systemKey`, #195, #1590; канал С проектом ведёт проект, без проекта и `systemKey=null` — по матрице прав — AUD-003, #866): состоящих/неизвестных пропускает, лимит 200 точный (блокировка строки беседы FOR UPDATE + перечёт в tx, #195); событие member_added (добавленному — user-комната gateway'ем)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PATCH /conversations/:id/members/:userId`                                             | Роль `{role: admin\|member}` (право manageSettings — дефолт владелец; только группы/каналы, #195); роль владельца неизменна; событие member_role_changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `DELETE /conversations/:id/members/:userId`                                            | Исключить (право removeMembers + иерархия: актёр строго старше цели; владельца нельзя; только группы/каналы без `systemKey`, #195, #1590; канал С проектом ведёт проект, без проекта и `systemKey=null` — по матрице прав — AUD-003, #866); черновик исключённого чистится; событие member_removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /conversations/:id/leave`                                                        | Самостоятельный выход участника (#1687): `group` и `project_channel` без `projectId` и `systemKey` (остальные → `400 VALIDATION_FAILED`, не-член → `404`). Под `lockConversation`: при выходе `owner` роль автоматически переходит старшему `admin`/старейшему `member` (`chat.member_role_changed`); удаляются участие, черновик, подписки и квитанции тредов; событие `chat.member_removed` с `left: true` (в группе пишет системный блок `chat_member_left`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE /conversations/:id`                                                            | Полное удаление беседы владельцем или администратором (`core.admin`, #1688, #1876): только участник (`404` нечлену); администратор — `direct` (кроме «Заметок»), `group` без `systemKey`, ручной `project_channel` без `projectId`/`systemKey`; владелец (`owner`) — только обычные `group` и ручной `project_channel` (иные типы/без прав — `403`, `systemKey`/проектный канал — `400 VALIDATION_FAILED`). Под `lockConversation`: сброс `ON DELETE RESTRICT` самоссылок `messages`, `DELETE FROM conversations`, события `chat.conversation_deleted` и `chat.backlinks_changed`; пост-коммит: аудит `chat.conversation_delete` + мета-аудит `chat.conversation_delete_meta` (`deletedBy: admin/owner`), файлы/аватар в корзину, подписчики `search`/`notifications`/`calendar`/`gateway`.                                                                                                                                                                                                             |
| `PUT /conversations/:id/draft`                                                         | Черновик: пустой текст = удаление; revision монотонно растит сервер (LWW)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /conversations/:id/messages`                                                      | Лента ВСЕХ сообщений беседы ASC (страница — новейшие, курсор назад по seq; ответы тредов — инлайн, как в моках: прямой/групповой чат рендерит их плоско, канальный вид фильтрует корни клиентом) или тред (`?threadRootId=`: корень первым на первой странице, курсор — по старейшему ответу). Курсор просмотров НЕ двигает                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /conversations/:id/attachments`                                                   | Витрина беседы (#211): страница `?type=image\|video\|audio\|document\|link` (keyset seq+порядок, ≤100) + счётчики всех категорий; `?threadRootId` — скоуп треда (с корнем); участник, нечлен 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /conversations/:id/attachments/counts`                                            | Счётчики витрины по категориям (ревизия 05.10): O(1) из денормализованных stats; `?threadRootId` — на лету; участник, нечлен 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /conversations/:id/read`                                                         | Квитанция просмотров `{ upToSeq, threadRootId? }` (идемпотентная): seq самой новой видимой строки вьюпорта; двигает watermark (GREATEST, кламп к last_seq), догоняет `last_read_at` при громких правках (`edit_notified_at`) и новых `@упоминаниях` в тихих правках (#1624) + событие `chat.message_read` только при движении (#102 р.2). Ответ `{ upToSeq, lastSeq, unreadCount, readAt }` — точный остаток непрочитанного (`ConversationsRepository.unreadCountFor`, тот же `UNREAD_COUNT_EXPR`, что список и сводка) и серверный `readAt` той же транзакцией: клиент применяет число и водяной знак сервера и не угадывает (#1127, #1624). Прочтение (лента или тред, в т.ч. повторное открытие с `target=0`) снимает `snoozed` у читателя и эмитит `chat.user_state_changed` при реальном снятии (#1960)                                                                                                                                                                                            |
| `POST /conversations/:id/messages`                                                     | Отправка: seq+вставка+вложения+гашение черновика+события в одной tx (отметку `snoozed` отправка/пересылка не снимает, #1960); `attachmentRenames` (#146) — имя, выбранное в окне отправки после загрузки: применяется в claim до DTO/события, только для ids из `attachmentIds`. В чатах задач и писем (#440) при упоминании активных не-участников ответ возвращает опциональный `mentionInvite { entityType, entityId, users, canInvite }` (права `canInvite` — вне tx через read-порты `TASK_CHAT_READER.canInviteObservers` / `LETTER_CHAT_READER.canInviteObservers`, I3)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PATCH .../messages/:messageId`                                                        | Правка текста и состава вложений (#188, #1624): `attachmentIds` — итоговый упорядоченный список (claim новых по owner / detach убранных / reorder), `attachmentRenames` — имена файлов, `notifyReaders` (по умолчанию `false`); только автор; `editedAt` при реальной смене; `editNotifiedAt` и `conversations.last_edit_notified_at` пишутся только при `notifyReaders: true` (повторная тихая правка `editNotifiedAt` не затирает). Тихая правка не сбрасывает галочки прочтения (`message-read-receipts.ts` проверяет `editNotifiedAt`) и не даёт непрочитанного; громкая правка для уже прочитавших (`last_read_seq >= seq`) поднимает только серый счётчик `unread_normal` (`is_edit_only` в `UNREAD_BUCKETS_LATERAL`, даже в личке и на старом `urgent`). Пересланная копия — только при совпадении `fwdAuthorId` с редактором (#1072)                                                                                                                                                            |
| `DELETE .../messages/:messageId`                                                       | Есть живые ответы → 200 надгробие; нет → 204 бесследно (#163)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST .../messages/batch-delete`                                                       | Свои: `{removed[], tombstones[]}`; чужие/удалённые пропускаются                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST .../messages/:messageId/pin` · `DELETE .../pin` · `GET /pins`                    | Закрепы (идемпотентный pin, свежие первыми)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST .../messages/:messageId/reactions`                                               | Toggle `{emoji, remove?}` → сообщение                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /conversations/:id/forward`                                                      | Копии в эту беседу: комментарий ПЕРЕД блоком; `forwardedFrom`=оригинальный автор; указатели источника (`conversationId`/`messageId`/`threadRootId`) персонализируются в `toDtos` через батч-проверку доступа (`message-forward-access.ts`, I8) и скрываются (`null`) для не-участников и в широковещательном `toFreshDto` (#1560)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Вложения (#57, реализовано): `POST /chat/attachments` — multipart-стрим
(поля `file`/`size`/`width`/`height`) → MinIO через порт `FILE_STORAGE`
(модуль files, ADR-0013) → строка `message_attachments` с `message_id IS
NULL`; `DELETE /chat/attachments/:id` — отмена из трея; привязка при
отправке — одноразовая (`attachmentIds`, claimAttachments). Лимиты: 100 МБ
на файл, ≤20 неотправленных (серверная сверка: fast-fail до загрузки +
перечёт под advisory-локом владельца в транзакции вставки; отказ —
объект хранилища убирается). Отдача — подписанные URL
`files/:id/content` (url в DTO; срок действия округляется до часового
бакета — URL стабилен в пределах часа, кэш браузера работает, #150).
Превью изображений (#150, ADR-0015; конвейер #221): для kind=image ≤10 МБ
(`SYNC_PREVIEW_BYTES`) миниатюра генерится СИНХРОННО в ответе загрузки —
optimistic-пузырь и получатели сразу несут лёгкое превью; тяжелее порога —
job в BullMQ (`thumbnail.queue.ts` → in-process воркер, concurrency 2).
sharp-метаданные (width/height перезаписываются серверно-авторитетно,
EXIF-поворот учтён) → WebP-дериват max-edge 800 (`FileObject.derivedFrom`
маркер деривата) → `thumb_file_id`; `thumbnailUrl` в DTO — та же подписанная
ссылка. Превью опционально: сбой/мусорный файл → null — клиент держит
заглушку и НЕ грузит оригинал в ленту (оригинал — только лайтбокс по клику);
фоновая готовность отправленного вложения привозит событие
`chat.attachment_preview_ready` ({conversationId, attachmentId,
thumbnailUrl}) — клиенты патчат плитку на месте; чтение ленты лениво
догревает сбойные miss'ы постановкой job'а. Backfill старых вложений:
`pnpm --filter @nodus/api exec tsx src/scripts/backfill-thumbnails.ts`.

Видео в чате (#250): `kind='video'` (mime `video/*`), плитка несёт постер,
длительность и play. Постер рождается в фоновой очереди (не в HTTP-запросе и
не при загрузке): ffprobe+ffmpeg — два внешних процесса, а цикл
«загрузил-отменил» иначе набивал бы очередь; job ставит ленивый прогрев ленты
(`preview-warmup`) после отправки, плитка до готовности живёт на клиентских
метаданных (контракт допускает). Клиент присылает width/height/durationMs
подсказкой (метаданные `<video>` до загрузки — бокс плитки не прыгает), сервер
перепроверяет авторитетно через `ffprobe` (`video-probe.ts`: первый настоящий
видеопоток, поворот displaymatrix/rotate меняет стороны, длительность из
format/stream с потолком 24 ч, пиковые габариты по ВСЕМ потокам) и снимает
кадр `ffmpeg` (`video-thumbnail.ts`: ~10% длительности, не позже 30 с,
`thumbnail=n=40` вместо чёрного первого кадра, `-map 0:<index>` — декодируется
именно проверенный поток, WebP max-edge 800). Защита конвейера (security #250):
`-protocol_whitelist file` у обоих бинарей (вход ffmpeg — URL, DASH/HLS-манифест
иначе сходил бы по внешнему адресу — SSRF), `-max_alloc 256MiB` и `-threads 1`
у ffmpeg, временный файл с seek-входом, таймауты 10/30 с с SIGKILL, потолки
вывода и габаритов (16K/40 МП — кадр гигантского «видео» не декодируется),
имя вложения санитизируется до хранения и при переименовании (`safeFileName`).
Метаданные пишутся той же фиксацией, что и постер
(`width/height/duration_ms`), событие `chat.attachment_preview_ready` несёт
`width/height/durationMs` — клиент правит бокс и бейдж без рефетча. Постер
опционален: сбой ffmpeg/битый ролик — тихий warn, строка живёт на клиентских
метаданных и заглушке. Бинари: Docker-образ api ставит `ffmpeg` (apk; в
рантайм-стадии), хост-контур задаёт `FFMPEG_PATH`/`FFPROBE_PATH` (gotcha
`docs/gotchas/windows-host.md`). Миграция
`message_attachment_video_duration` добавляет `duration_ms` и переклассифицирует
старые строки mime `video/*` в `kind='video'` (защита WebM-стикеров — отдельная
миграция `message_attachment_video_sticker_guard`); постеры старых роликов
догревает тот же ленивый прогрев ленты.

Стикеры (#143, `stickers/` поддомен): паки личные/корпоративные,
дистрибуция «из чата». `GET /chat/stickers/packs` — мои (корпоративные +
свои + установленные, со стикерами целиком — пилотный объём);
`GET /packs/:id` — деталь (поповер из чата, пак может быть не в «моих»);
`POST /packs {title, scope}` (corporate — право `sticker.manage` — гейт
в сервисе: условие зависит от scope тела, декоратор маршрута не годится;
лимит 20 личных — перечёт под advisory-локом владельца); `PATCH /packs/:id` (переименовать), `DELETE /packs/:id`
(soft — «для всех»: пак исчезает из пикеров, сообщения рендерятся по
снапшоту `message_attachments.sticker_meta`; файлы не чистим — сообщения
держат те же file_id); `POST /packs/:id/stickers` — multipart (emojis
JSON-строка 1–3, size, width/height — поля ДО файла, gotcha #57):
валидация по **magic bytes** (mime клиента не верим): PNG/WebP ≤512КБ,
WebM ≤256КБ (длительность — клиентская пре-валидация; ffprobe на сервере
нет — граница скоупа); GIF/SVG — отказ `CHAT_STICKER_INVALID`; лимит 120
стикеров/пак перепроверяется в транзакции под локом строки пака; `DELETE /stickers/:id` — убрать
из пака (файл остаётся — отправленные сообщения живут);
`POST|DELETE /packs/:id/install` — «себе» (PK-идемпотентно). Стикер-
сообщение — обычный POST messages с `stickerId`: в транзакции отправки
проверка доступа (корпоративный | владеет | установлен), INSERT
вложения kind='sticker' со снапшотом пака (замораживается навсегда, как
reply-цитаты); стикер монолитен — текст/обычные вложения с ним →
VALIDATION_FAILED; черновик при stickerId НЕ гасится (keepDraft: набранный
текст живёт).
События `chat.sticker_pack_*`/`sticker_added|removed` несут `scope` и `audience` (#318):
личный пак — владелец + установившие (читаются в транзакции изменения), корпоративный —
`audience: []`, gateway шлёт всем; `sticker_pack_installed|uninstalled` — только установившему.
Право `sticker.manage` сидится роли admin (PK-идемпотентный досев в seed);
`video/webm` добавлен в INLINE_MIME отдачи файлов (проигрывание `<video>`).

Вне контура до смежных треков:
автоканалы проектов. «В задачу» — не эндпоинт чата: клиент создаёт задачу
`POST /tasks` с `sourceMessageId` (доступ к сообщению — read-порт
`CHAT_MESSAGE_ACCESS`, дедуп — в tasks).

### Чат задачи (#252, `task-chat/`)

Беседа задачи — обычная беседа `type='task'` (`conversations.task_id`,
частичный unique — арбитр гонки). Состав = участники задачи через read-порт
`TASK_CHAT_READER` (`modules/tasks/ports`): постановщик — owner, остальные —
member, наблюдатель добавляется без звука (Битрикс24) и пишет наравне с
остальными; выбывший участник теряет членство (история остаётся). ручные мутации состава/инфо по типу недоступны — состав ведёт задача
(подсказка `mentionInvite` при упоминании не-участника проверяет право
через `TASK_CHAT_READER.canInviteObservers`, #440).
Синхронизация идемпотентна: обработчики `task.created|assigned|
participants_changed` и `GET /chat/conversations/by-task/:taskId (участник задачи или её решающий — read-only, #433)`
(find-or-create при первом открытии; задача не видна или пользователь не
участник — 404). Переименование задачи (`task.updated` с `title`) —
`chat.conversation_updated`. Вкладки мессенджера — серверный фильтр
`GET /chat/conversations?scope=chats|entities` (`entities` = task + letter)
со своей курсорной пагинацией; без `scope` — всё (пикеры, гейт ленты).
Состав читается после `FOR UPDATE` беседы (гонка двух sync не возвращает
выбывшего); видящий задачу не участник (руководитель, `task.view_all`)
получает 404 без find-or-create. «Отметить как результат» принимает только
сообщения беседы самой задачи.
**Вне #252:** системные строки событий задачи (переход, ответственный,
срок) — #313: у мессенджера пока нет вида служебных сообщений.

### Чат письма (#55, `letter-chat/`)

Беседа письма — беседа `type='letter'` (`conversations.letter_id`, частичный
unique — арбитр гонки). Состав = адресат (owner) + участники
`letter_participants` через порт `LETTER_CHAT_READER` (модуль correspondence,
чистые наблюдатели входят с `muted: true`, #440);
регистратор в чат не входит (В2). До регистрации беседы нет — roster null.
Право приглашения упомянутых не-участников (`mentionInvite`, #440) проверяет
`LETTER_CHAT_READER.canInviteObservers`.
Синхронизация идемпотентна: обработчики `correspondence.letter_registered|
participants_changed|deleted` и `GET /chat/conversations/by-letter/:letterId`
(не участник — 404 без оракула); правка темы (`letter_updated` с `subject`) —
`chat.conversation_updated`. Блок `letter_transition` пишется по
`letter_stage_changed` с `recordId` и причиной (закрытие без регистрации,
отмена регистрации), текст сообщения — причина, цвет чипа — из каталога
стадий; ключ идемпотентности — `letter-transition:<event.id>`. Пишет только
участник беседы: актор вне состава (например, регистратор канцелярии, В2) —
warning в лог и пропуск блока; переход и журнал письма при этом в силе,
история письма показывает событие.
Счётчик `commentsCount` задачи пересчитывает модуль tasks по
`chat.message_sent|message_deleted` через `CHAT_MESSAGE_ACCESS.taskDiscussion`.
Realtime-доставка/typing/presence — WS-gateway (#104, `apps/gateway`).
TTL/автоудаление сообщений — вне продукта навсегда
(решение владельца 24.09, #96).

## Репозитории и сервисы (I5: по ответственности)

- Message: `messages.repository` (чтение: по id, лента/тред, батчи маппера),
  `messages-write.repository` (seq, идемпотентная вставка, replay-ключи,
  вложения отправки/пересылки, лимит важных), `messages-lifecycle.repository`
  (правка, надгробие/бесследно, каскад якорей), `messages-read-state.repository`
  (watermark квитанций); формы рядов и `MESSAGE_COLS` — `message-row.ts`.
- Conversation: `conversations.repository` (чтение: список, участие, состав),
  `conversations-write.repository` (find-or-create, группа, название/аватар,
  лок строки), `conversation-members.repository` (запись участия),
  `conversation-drafts.repository` (черновики).
- Витрина: `vault.repository` (чтение) / `vault-write.repository` (проекция
  ссылок + Δ stats в транзакциях состава) / `vault-kinds.ts` (классификация).
- Избранное: `favorites.repository` (закладки) / `favorite-sources.repository`
  (панель источников).
- Сервисы действий: `message-actions.service` (пересылка),
  `message-pins.service`, `message-reactions.service`, `thread-watch.service`;
  подготовка/эффекты отправки — `messages-send-prepare.ts`; DTO —
  `message-dto.mapper` + `message-attachment.dto` / `message-reply-preview` /
  `message-read-receipts`.

## События (outbox, I9; каталог — api-conventions.md, схемы — contracts)

`chat.conversation_created` · `chat.conversation_updated` (название/аватар, #186) ·
`chat.member_added` · `chat.member_removed` (#186) ·
`chat.member_role_changed` (#186) · `chat.message_sent`
(+`thread_created` первым ответом) · `chat.message_edited` ·
`chat.message_deleted` (payload.obliterated, `wasPinned?: true` при авто-unpin #2060) · `chat.message_read` (upToSeq —
галкам; unreadCount — точный личный остаток, уходит только в user-комнату
читателя для его устройств, #771) ·
`chat.message_pinned` / `chat.message_unpinned` · `chat.reaction_added` /
`chat.reaction_removed` · `chat.attachment_updated` (мост `file.version_created`
→ беседы с вложением; подписка `events/file-version.handler.ts`, #182 — версия
подхватывается клиентами без F5). Избранное (#171):
`chat.favorite_added / removed / updated` — ТОЛЬКО user-комната владельца.
Стикеры (#143): `chat.sticker_pack_created /
_updated / _deleted` · `chat.sticker_added / _removed` ·
`chat.sticker_pack_installed / _uninstalled` (установка — событие только при
реальной вставке PK). Payload минимальный и клиентски видим (будущий
WS-fanout рассылает те же события).

## Лимиты

- Текст сообщения ≤ 16 000, черновик ≤ 16 000 (`MESSAGE_TEXT_MAX_LENGTH`), частичная цитата ≤ 1024 (усечение
  снапшота — 160), batch/forward ≤ 100 сообщений, участников ≤ 200 (лимит точный: FOR UPDATE на строке беседы сериализует одновременные добавления, #195).
- `Idempotency-Key` отправки/пересылки — 1–128 символов (`readIdempotencyKey`,
  #243): значение транслируется участникам как `clientMessageId` DTO/WS
  (копии пересылки — суффиксы `:i`/`:c`, контракт ≤ 160); вне диапазона —
  сервер молча генерирует свой ключ.
- Избранное (#171): цепочка ≤ 100 сообщений/звёзд, метки-эмодзи ≤ 20/карточка
  (эмодзи ≤ 16); звезда идемпотентна (PK user×message).
- Пагинация ≤ 100 (дефолт 50); курсоры opaque base64url.
- Вложения (после #57): 100 МБ/файл, 20/сообщение, привязка одноразовая.
- Стикеры (#143): PNG/WebP ≤512 КБ, WebM ≤256 КБ (без звука, ≤3 с — клиентская
  пре-валидация длительности), ≤120 стикеров/пак, ≤20 личных паков, эмодзи
  1–3/стикер; magic bytes — серверная истина формата.
- Аватарки (#186): PNG/JPEG/WebP ≤10 МБ (потолок-страховка; клиентское сжатие
  — #191), сторона ≥64 (magic bytes — сервер);
  дериват — квадратный WebP по меньшей стороне (≤640), устанавливаются на
  беседу (группы/каналы, право changeInfo) и свой профиль (directory).

## Тесты

- Unit: permissions, reply-snapshot, computeReadAt, cursor.util, сервисы
  (моки репозиториев), стикеры (magic bytes, лимиты, права — stickers/*.test).
- Integration (живые PG/Redis, `test:integration`): контракты всех маршрутов,
  гонки (параллельный дубль отправки → 1 строка; 20 параллельных вставок →
  seq 1..20 без дыр; find-or-create race → 1 беседа), пагинация без
  потерь, outbox-атомарность, unread/readAt циклы, стикеры сквозной
  (create→upload→send→install→send→soft-delete, chat-stickers.integration).

#212 Превью ссылок (`link-previews/`, ADR-0018): асинхронный конвейер —
сообщение летит мгновенно, карточка дозревает фоном. Слушатель
`chat.message_sent/edited` (`message-links.handler.ts`) берёт готовую
проекцию `message_links` → URL без кэша → BullMQ `chat-link-preview`
(jobId = нормализованный URL, дедуп; транзакцию отправки не трогаем).
Воркер `link-preview.worker.ts` → `link-preview.service.ts`: наши
SSRF-гварды (схема, порт 80/443/дефолт, без кредов; self-домены —
карточка без фетча) + linkpeek (приватные диапазоны, ручные редиректы с
ревалидацией, 30 КБ, 8с) + per-user лимит ~30 фетчей/час
(`link-preview.rate-limiter.ts`); og:image → sharp-дериват ≤640px webp в
SILO (без хотлинков); кэш `link_previews` (нормализованный URL —
`url-normalize.ts`, общий для ключа и обогащения): ready 24ч (только для HTTP
2xx; 4xx/5xx уходят в failed без показа страницы ошибки; stale-while-revalidate
#1675 — готовые `ready`-карточки не прячутся после истечения 24ч и их
`image_file_id` не сносится уборкой, а отсутствующие и просроченные URL
лениво ставятся на фоновый допрогрев при чтении ленты/витрины не чаще раза в
час на URL) / failed 1ч (заглушка из домена, главный режим отказа I11; при
повторном сбое уже готового `ready`-превью снимок сохраняется) / blocked
бессрочно.
Готовность — событие `chat.link_preview_ready` (комната беседы; payload
несёт DTO-снимок). Чтение: DTO сообщения `linkPreview` ПЕРВОЙ ссылки
(батч-кэш в `message-dto.mapper.ts`; toFreshDto — null, скелетон на
клиенте), витрина `GET ?type=link` — `preview` в элементах (батч).
Ленивый прогрев: только новые события, бэкфилла нет.

## Вид сообщения и блок перехода (#380)

`messages.kind` (`text | poll | system | task_transition | task_action | task_press | letter_transition | step_message`) + `payload JSONB` (единая подсистема `system/` описана ниже; одноразовый скрипт перевода исторических строк Bitrix24 `b24:%` — `apps/api/prisma/scripts/migrate-bitrix-system-messages.sql`). Обработчик `task.stage_changed` с `recordId` и непустой причиной/итогом пишет в беседу задачи сообщение `kind='task_transition'`: автор — нажавший, `text` — причина (поиск/цитаты/превью уведомлений работают по тексту), `payload` — `TaskTransitionBlock` (кнопка, статусы, подпись, счётчики файлов/сообщений). Идемпотентность — `client_message_id = task-transition:<event.id>` в существующем unique `(author_id, client_message_id)`; повтор доставки outbox блок не дублирует. Правка блока — 403 (журнал и чат не расходятся), удаление — по общим правилам. Пишет только участник беседы задачи: актор вне состава (держатель права обхода условий, #741) — warning и пропуск блока. Исключение: если сам переход сменил ответственного, а нажавший был прежним — блок пишется, хотя `sync` уже снял его с беседы: признак «был участником в момент нажатия» несёт `previousAssigneeId` события (читается из события, а не из текущего состава — событие `task.assigned` приходит раньше и успевает синхронизировать беседу). Журнал перехода остаётся в обоих случаях.

Блоки отметок сбора (#434): `task.press_submitted` → `kind='task_press'` («Иванов сдал результат», текст результата, число файлов), `task.press_returned` → тот же вид с состоянием `returned` (причина и число возвращённых). `client_message_id = task-press:<event.id>`; для раундов «Все сотрудники» (`broadcast=true`) блоки не пишутся — анти-спам на весь штат.

Сообщение шага кнопки или правила (#634, #1966): `workflow.step_message` → `WorkflowStepMessageHandler` (`task-chat/workflow-step-message.handler.ts`) → `WorkflowStepMessageService` пишет сообщение `kind='step_message'` в чат записи (`record_chat`: беседа задачи или письма) или в канал проекта (`project_channel`); в payload записывается дискриминатор `source: 'step' | 'rule'`. Для ручной кнопки (`via.kind === 'step'`) действует предохранитель #741 (автор вне беседы сообщение не пишет); для автоматического правила (`via.kind === 'rule'`) при владельце вне беседы (или без владельца) сообщение пишется системно от `CHAT_SYSTEM_AUTHOR_ID` (`actorId: null` в outbox) без добавления владельца в участники беседы, а при пустой беседе — warn и пропуск; идемпотентность — `client_message_id = workflow-step:<event.id>`.

`GET /chat/conversations/:id/messages/lookup?ids=` — живые сообщения беседы по id (≤50, только участник, иначе 404): окну перехода нужны файлы/сообщения итога вне загруженной ленты. Read-порт `CHAT_MESSAGE_ACCESS` получил `attachmentCount`, батч `taskMessages` (один SQL с членством и `task_id`) и `countAttachments` (факт задачи, без проверки зрителя); методы принимают `tx`, чтобы чтение шло клиентом транзакции (gotcha realtime).

## Голосовые сообщения (#1172, `voice/`)

- Загрузка: `POST /chat/attachments` принимает multipart-поля `kind=voice`, `durationMs` и `waveform` (JSON-массив пиков `0..100`, ресемплируется на сервере до ≤64 столбиков). Проверка белого списка аудио-MIME (`audio/webm|ogg|mp4|mpeg|wav|aac|x-m4a`), лимиты 25 МБ и 10 мин (+5 с допуск), проверка реального аудиопотока и длительности через `ffprobe` (`voice-probe.service.ts` с `-protocol_whitelist file`, `-probesize 1M`, `-analyzeduration 2M` и семафором параллелизма → `429 RATE_LIMITED` при перегрузке; при отсутствии бинаря на dev-хосте мягкий fallback). Если клиент не передал `waveform` или прислал битое поле, сервер вычисляет 64 PCM-пика через `ffmpeg`. В `files.controller.ts` аудио-MIME разрешены как `inline` с Range/206.
- Статус прослушивания: таблица `message_voice_listens (message_id, user_id)` — маршрут `POST /chat/conversations/:id/messages/:messageId/listened` (членство в беседе, живое сообщение с голосовым, идемпотентность) + событие `chat.voice_listened` в outbox (gateway доставляет только в user-комнату зрителя). В `MessageDtoMapper` личный статус подтягивается одним батчем на страницу ленты (`listened`), а общий broadcast `toFreshDto` отдаёт `listened: false` (клиент нормализует по `author.id === meId`).
- Витрина «Аудио» (`vault-kinds.ts`, `vault.repository.ts`, `vault-write.repository.ts`): `kind='voice'` классифицируется как `audio` и учитывается в Δ-счётчиках отправки, удаления и пересылки; `copyAttachments` копирует `waveform` и поля транскрибации; цитата хранит `attachmentKind='voice'` и `voiceDurationMs`.
- Транскрибация голосовых (#1241, I11/I13): сменный порт `STT_PROVIDER` (`core/ports/stt-provider.port.ts`, глобальный `SttModule` — `HttpOpenAiSttProvider` при `STT_ENABLED=true` или `NoopSttProvider` при выключенном профиле `ai-stt`) и адаптер `SttVoiceTranscriber` (`VOICE_TRANSCRIBER`, потоковое чтение из `FILE_STORAGE` в `Buffer` с потолком 25 МБ без временных файлов). При отправке голосового (`durationMs ≤ STT_MAX_DURATION_MS`, по умолчанию 15 мин) в транзакции `MessagesService.send` ставится `transcript_status='pending'`; слушатель `VoiceTranscribeOnSentHandler` (`chat.message_sent`) ставит задачу в BullMQ-очередь `voice-transcribe` (`jobId=vtr-<fileId>`, `concurrency: 1` под 1 GPU, 3 попытки с exponential backoff, `removeOnComplete: true`). Воркер обновляет все живые копии вложения по `file_id` (оригинал + пересылки) и эмитит `chat.voice_transcribed` через outbox (gateway доставляет в `conv:{conversationId}`, модуль `search` переиндексирует `transcriptText` в `search_documents`). Повтор при сбое: `POST /chat/conversations/:id/messages/:messageId/attachments/:attachmentId/transcribe` (членство в беседе, идемпотентный CAS строго `failed → pending` с проверкой `durationMs ≤ STT_MAX_DURATION_MS` и троттлингом повторов `429 RATE_LIMITED`). Контейнер `nodus_stt` (`vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e`, `GIGAAM_MODELS=v3_e2e_ctc`, `MODEL_IDLE_TIMEOUT=600`, `CUDA_MEM_LIMIT_MB=2048`, `no-new-privileges`) живёт в `nodus_internal` под профилем `ai-stt` с томом кэша `nodus_stt_cache:/app/data`; при `STT_ENABLED=true` обязателен `STT_AUTH_TOKEN` (≥ 16 символов). Для первичной загрузки весов модели в пустой том на изолированном сервере: `docker run --rm --gpus all -v nodus_stt_cache:/app/data -e GIGAAM_MODELS=v3_e2e_ctc vvpreo/up-and-run-stt:cuda12@sha256:f51c77fcd8be686d5645fd5c56d2f110739228e5a9180b1323313d239dcca80e` (дождаться загрузки и остановить).

## Опросы (#1121, #1359, ADR-0060)

`messages.kind='poll'`: `text` — вопрос (поиск/уведомления/цитаты), `payload` — `PollBlock` (pollId, вопрос, варианты, настройки). Создание идёт ОБЩИМ путём отправки: `POST /chat/conversations/:id/messages` с полем `poll` (seq, идемпотентность `(author, client_message_id)`, outbox `chat.message_sent`, уведомления — без второго механизма); в личных переписках (`direct`) создание отклоняется — `400 CHAT_POLL_DIRECT_FORBIDDEN` (#1793), уже существующие опросы в `direct` остаются читаемыми и голосуемыми. Для опроса `chat.message_sent` не несёт viewer-specific `message` (права/итоги автора нельзя рассылать всем) — клиенты рефечат событие под себя. Динамика — `message_polls` / `message_poll_options` / `message_poll_votes`; DTO `message.poll` (`PollView`: счётчики, `myOptionIds`, `recentVoters`, `options[].sampleVoters`, `allowAddOptions`, `canVote/canClose/canEdit/canExport/canAddOption`, `membersCount`) собирается батчем в `message-dto.mapper.ts` (аватары голосующих гидратируются в том же батче `loadRefs` без N+1 запросов из ленты; анонимные опросы не загружают профили голосующих вовсе), `toFreshDto` — один запрос в транзакции. Порядок голосов в `PollsRepository` детерминирован (`createdAt desc, optionId asc`), а `optionIds` и `myOptionIds` отсортированы по `sortOrder` вариантов (I7).

Эндпоинты: `POST …/messages/:messageId/poll/vote` (итоговый набор вариантов), `DELETE …/poll/vote` (отмена своего голоса; гейт `revote`; повтор — no-op без аудита), `POST …/poll/options` (свой вариант — любой участник открытого неанонимного опроса при `allowAddOptions=true`; иначе `403 CHAT_POLL_ADD_OPTION_DISABLED`; ≤12 вариантов, ≤3 от одного участника, дубль — 409, payload-снапшот обновляется без `editedAt`, аудит `chat.poll_option_add`, событие `chat.poll_edited`), `POST …/poll/close` (идемпотентно), `PATCH …/poll` (автор до первого голоса), `GET …/poll/voters` (только открытый при `resultsVisible`; анонимный — 403; отдаёт `items`, `total` и `nonVoters` — действующих участников беседы без голоса), `GET …/poll/export.xlsx` (автор или owner/admin; в `direct` — только автор). Права: создание — `post` (в `direct` запрещено — `CHAT_POLL_DIRECT_FORBIDDEN`); голос и свой вариант — членство (подписчик канала голосует и предлагает, даже если не может писать); закрытие/выгрузка — автор или owner/admin; не член — 404. Голос не создаёт сообщение и не двигает непрочитанное. Текст варианта/вопроса хранится в NFC (сохраняются `№`, дроби, составные эмодзи), очищаются только управляющие/невидимые символы; дубли сравниваются отдельным ключом (NFKC + без ZWJ/VS). В анонимном опросе `allowAddOptions` принудительно выключен, голос/отзыв пишутся в `audit_logs` без `actorId/ip/user-agent` (анонимность не раскрывается журналом); закрытие и правка — действия модерации, актор в журнале остаётся; выгрузка пишет актора всегда. Правка опроса и удаление сообщения сериализуются блокировкой `FOR UPDATE OF poll, message` (TOCTOU).

События `chat.poll_vote` / `chat.poll_closed` / `chat.poll_edited` несут только `{conversationId, messageId, pollId}` (без выбора и имён — анонимность не утекает через WS); клиенты коалесцированно рефечат ленту, аватары и «кто голосовал». Автозакрытие — по `closes_at`: сервер считает закрытым при чтении/голосовании, клиент переключает карточку локальным таймером и по сроку инвалидирует ленту и список голосующих (иначе нули вместо итогов); отдельной джобы в v1 нет. Анонимный опрос не отдаёт имена никому (включая автора), выгрузка — только «Итоги». Создание опросов в `direct` запрещено (#1793); существующие опросы в личных переписках остаются доступными.

Excel — `PollExportService` (ADR-0061): листы «Итоги», «Голоса», «Не голосовали»; ФИО/подразделение/должность из `USER_PROFILE_READER.findExportProfiles`, права и аудит `chat.poll_export` (потоковая отдача через `StreamableFile`, запись не теряется), `Content-Disposition` с `filename*` и ASCII-fallback. «Не голосовали» — только действующие (уволенные не в знаменателе), выбывший проголосовавший остаётся в числителе. Пользовательский текст экранируется от Excel Formula Injection (`'` и `format: '@'`). Автофильтр — только на таблицах с данными, с `_xlnm._FilterDatabase` в `workbook.xml`. Общий писатель `.xlsx` переиспользует #446.

## OCR вложений и поисковая проекция сообщений (#1250, ADR-0050)

- **Постановка в OCR:** при отправке (`MessagesService.send`) и добавлении новых вложений в правке (`MessagesService.edit` → `syncEditAttachments`) в той же транзакции outbox (I9) для поддерживаемых форматов публикуется `file.ocr_requested` с `sourceKind: 'chat_doc'` (PDF/DOCX, приоритет 8) или `'chat_image'` (растровые изображения/скриншоты, приоритет 20, проходят двухступенчатый фильтр в `files` и `nodus_ocr`). Стикеры, видео и голосовые пропускаются.
- **Приватность чатов конфиденциальных писем, задач и секретных проектов (ADR-0050, #1250, #1264, #1709):**
  - В беседах `type = 'letter'`, `type = 'task'` и проектных беседах (`conversations.project_id`) конфиденциальных/секретных и удалённых сущностей (`LETTER_CHAT_READER.textDeniedLetterIds`, `TASK_CHAT_READER.confidentialTaskIds`, `PROJECT_READER.knowledgeStates` — все fail-closed) `MessagesService` не публикует `file.ocr_requested`.
  - Контрибьюторы `LetterChatConfidentialFileAccess`, `TaskChatConfidentialFileAccess` и `ProjectChatConfidentialFileAccess` выставляют `textDenied: true` и `isTextDenied(fileId, tx?) = true` — фоновый OCR и `GET /files/:id/text` заблокированы при сохранении доступа участников к просмотру самого файла.
  - `MessageActionsService.forward` (#2006) разрешает пересылку сообщений **из** открытых/личных/групповых бесед **в** секретные проекты и конфиденциальные беседы (с предварительным клонированием не-стикерных вложений через `FILE_STORAGE.clone` в новые `file_id` и обнулением `transcript_status`/`transcript_text`, чтобы не отравлять `textDenied` исходных открытых файлов и не делить редактируемые документы в ONLYOFFICE), а также свободно **внутри одного и того же секретного проекта** (между чатом/каналом/живой папкой проекта, его задачами и подключёнными к нему письмами, включая конфиденциальные — с каноническими блокировками `FOR SHARE` `projects → tasks → letters` и `assertConversationVisibleForAi` для облачного ИИ); вынос **из** секретного проекта или конфиденциальной беседы наружу запрещён (`403 CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN` после проверки членства, без оракула и fail-closed).
  - При смене флага `confidential = true`, переносе задачи в секретный проект, переводе проекта в `secret` или удалении письма/задачи (`ChatConfidentialFilesHandler` на события `correspondence.letter_updated|deleted`, `task.updated|deleted`, `project.updated`), при удалении сообщения или отвязке вложения при правке (`MessagesDeleteService`, `purgeOrphanAttachmentsAfterEdit`) очищается кэш текста через `FILE_TEXT_PURGER` (с публикацией `file.text_purged`, сносом `search_chunks` по `fileIds` и переиндексацией, в т.ч. ранее пересланных копий).
- **Поисковая проекция (`MessageSearchSourceProvider`) и видимость бесед (`MembershipReaderProvider`, #1709, #1833):** заполняет `attachmentFileIds` и `linkedFileIds` (для таблицы `search_document_files`) для постраничного FTS/trigram поиска по `file_text_pages`, отсекает файлы с `FileAccessRegistry.filterTextDenied` и заражённые/удалённые объекты, переносит имена и краткие выдержки вложений в `keywords` (вес C, ниже собственного текста сообщения вес B), поддерживает потоковый обход по проекту/задаче/письму и `loadByFile(fileId)`. Для `project_chat` и `project_node` конфиденциальность определяется по реальной видимости родительского проекта (`open` vs `secret`, без `projectId` — fail-closed); самостоятельные каналы `project_channel` с `projectId = NULL` (вкл. «Замечания Нодуса») открыты для индексации и умного поиска (доступ к сообщениям режется членством в беседе). Для сообщений бесед конфиденциальных писем, задач и секретных проектов выставляются `confidential: true`, `aiExcluded: true` и `attachmentFileIds: []` без выдержек OCR; сообщения удалённых писем и задач отдаются как tombstone. `readableConversationIds` учитывает скрытые секретные проекты (`hiddenProjectIds`) и включённые фичефлаги модулей (I10) как в поиске, так и в обратных ссылках (`BacklinksService`).

## Реактивная синхронизация из смежных доменов (#1585)

- `TaskChatService` / `TaskUpdatedChatHandler` / `TaskTypeChangedChatHandler` (`task-chat/`): при смене реквизитов карточки задачи (`title`, `assigneeId`, `deadline`, `stageId`), при `task.assigned` (даже если ростер не изменился), при смене типа (`task.type_changed`) и при открытой смене стадии/статуса (`stageChanged`/`statusChanged` без изменения `entity_closed`) публикуется `chat.conversation_updated` для живого обновления `TaskRef` в списке и шапке чата.
- `LetterChatService` / `LetterUpdatedChatHandler` (`letter-chat/`): при смене `subject`, `regNumber`, `responseDeadline`, `counterpartyId` и открытой смене стадии (`correspondence.letter_stage_changed`) публикуется `chat.conversation_updated`.
- `ProjectChatService` / `PROJECT_CHAT_HANDLERS` (`project-chat/`): события `project.node_created|updated|moved|deleted` и изменение цвета и шифра проекта (`color`, `cf.${SYSTEM_FIELD_IDS.projectCode}`) публикуют `chat.project_activity` по ростеру проекта для мгновенного обновления дерева папок и списка проектов без F5; для заголовка проектного канала используется узкий метод `ProjectChatReader.projectTitleForChat`.

## Усиление прав доступа, приватности и целостности мессенджера (#1711)

- **Приватность STT и эпизодов:** `VoiceTranscribeService` / `VoiceTranscribeHandler` пропускают расшифровку в конфиденциальных беседах (включая секретные проекты), не помещают `transcriptText` в payload события `chat.voice_transcribed`, а `ChatConfidentialFilesHandler` очищает накопленные расшифровки при переводе сущности в конфиденциальный/секретный режим или удалении; `MessageSearchSourceProvider` и `ChatEpisodeReaderProvider` применяют fail-closed проверку секретности проекта.
- **Права редактирования файлов, закрепов, реакций и ролей:** `ChatFileAccess` + `ProjectChannelFileAccess` выдают `canEdit: true` только в незакрытых беседах с фактическим правом публикации; `MessagePinsService` проверяет право публикации и блокирует целевое сообщение (`FOR UPDATE`) с фильтром неудалённых строк; `MessageReactionsService` ограничивает длину эмодзи (`≤32`), число реакций одного пользователя (`≤10`) и число уникальных реакций на сообщение (`≤50`); `ConversationMembersService.updateRole` запрещает самоизменение роли и требует строгой иерархии ролей (`manageSettings` фиксирован на `owner`).
- **Жизненный цикл участников и лента проекта (#1686, #1711):** при `directory.user.deactivated` `UserDeactivatedChatHandler` **сохраняет** строку `conversation_members` для автовозврата при повторном приёме, передаёт роль `owner` первому активному участнику в ручных группах/каналах (понижая уволенного до `member` тихим событием `silent: true`) и не пишет системное сообщение об исключении; исключение — две системные корпоративные беседы (`company_general`, `company_news`), где `CompanyUserDeactivatedChatHandler` временно удаляет уволенного и зачисляет его обратно при восстановлении; физическое удаление из остальных бесед выполняется только на `directory.user.deleted` (отмена приглашения). Основной список участников, `membersCount`, `membersPreview`, лимит `200`, `urgent`, уведомления (`MembershipReaderProvider`) и непрочитанные учитывают только активных; свёрнутый список `?deactivatedOnly=true` и поле `deactivatedMembersCount` доступны только `owner`/`admin`/`core.admin`. Старые личные чаты (`direct`) с уволенными скрываются из обычного списка и `unreadSummary`, но находятся поиском по имени и блокируют отправку и пересылку новых сообщений (`409 CHAT_PEER_DEACTIVATED`, также запрещена смена роли уволенного). Ростеры проектов, задач и писем фильтруют неактивных сотрудников; `LetterStageChangedChatHandler` пересинхронизирует состав беседы при смене стадии письма; `ProjectSpaceService` / `ProjectVaultService` / `checkProjectFeedAccess` скрывают приватные задачи и незарегистрированные письма; `BacklinksService` и `refs()` отфильтровывают удалённые сущности и секретные проекты.
- **Прогрев превью и медиапроверка:** write-пути отправки/правки/пересылки/закрепления не запускают фоновый прогрев превью ссылок, а обход rate limit в `LinkPreviewWarmupScheduler` применяется только для обновления устаревших `ready`-записей; `VoiceProbeService` и `video-thumbnail` проверяют сигнатуры аудиофайлов, ограничивают список форматов `ffprobe` и обрабатывают отсутствие бинарника строго по коду `ENOENT` (fail-closed в production).
- **Закрытые проекты и выравнивание `/feed` ↔ `by-task` (#1794):** `TaskChatService.openForUser` синхронизирован с `checkProjectFeedAccess` — участник открытого проекта из `roster` открывает ветку публичной неконфиденциальной задачи в `readOnly` (с возможностью `join`), а `TaskChatController.byTask` передаёт полный `AuthUser` в `ConversationsService.item`. При смене `entity_closed` (закрытие/переоткрытие задачи) `TaskChatService.syncEntityState` запускает `sync()`, чтобы внешние участники закрывшейся задачи закрытого проекта немедленно удалялись из `conversation_members`.
