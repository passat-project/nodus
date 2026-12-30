# Модуль `correspondence` (#55, ADR-0027)

Письма компании на движке «Процессы»: очередь «Новые», регистрация с
нумерацией, журналы «Входящие»/«Исходящие», карточка с реквизитами, файлами,
историей и чатом. Заменяет СЭД «Е-дело» и папки Bitrix24.

## Что здесь

| Папка       | Содержимое                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `letters/`  | Контроллер `/api/v1/letters`, чтения (списки, карточка, адресаты), мутации (ручное создание multipart, правка реквизитов — и незарегистрированного по месту в карточке, спам, присоединение/приглашение в обсуждение, личный признак «просмотрено»), проверка регистрационных полей, маппер DTO, разбор multipart; писатель реквизитов резолюции, блок «Поручения» и держатели «требует моего действия» (#463), контроллер сбора отметок `/letters/:id/press/*` (#463)                                                                                                                                                                                                                                                                                                                                                                                      |
| `workflow/` | Адаптер категории `letter` для движка «Процессов», применение окна «Регистрация» и раздела «Поля», смена стадии с событиями, сервис переходов; цель шагов кнопок (#634) — `letter-step-target.ts` (маркер `stepRecordKind = 'letter'`, шаги пишут реквизиты письма правилами обычной правки, системные поля и срок — писателем резолюции, #463); хост сбора отметок `letter-press-host.ts` (+ `letter-press-events.ts`, `letter-press-host.repository.ts`, #463)                                                                                                                                                                                                                                                                                                                                                                                            |
| `history/`  | История карточки из event log по агрегату `letter`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mail/`     | Подсистема приёма почты (#56, ADR-0035): порт `MAIL_CLIENT` (imapflow), событийный парсер mailparser, писатель письма (temp-файл → хранилище → одна транзакция), цикл приёма IDLE/фолбэк, SMTP-транспорт очередью                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ports/`    | `LETTER_CHAT_READER` — порт для моста чата (состав беседы с `muted` и `ownerActive` — неактивные сотрудники фильтруются, ссылки живых писем `deletedAt: null` с `correspondentName`/`deadline` и `searchIds` для вкладки «Письма» в пространстве проекта #1510, видимость, `canInviteObservers` #440, батчевый `nonPublicLetterIds` и транзакционный `joinAsObserver` с `expectedProjectId` и строгим payload `LETTER_PARTICIPANTS_CHANGED` #1711); `LETTER_FIELD_VALUES_READER` — число писем с заполненным атрибутом (#575) для окна удаления определения; `LETTER_VISIBILITY_READER` — видимость писем для счётчика «Писем» карточки CRM (#461); `LETTER_FORMULA_VALUES` — письма как источники формул (#632); `LETTER_LOCK` — блокировка строки письма `FOR UPDATE` для шагов создания задач и сериализации записей без прямого SQL к `letters` (#1109) |
| `access/`   | Одна функция видимости и прав карточки (Р7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Приём почты (#56, ADR-0035)

Общий ящик канцелярии (Kerio Connect, IMAP 993) — источник входящих.
Подсистема с собственным рубильником `mail-reception` (default false, сид
миграцией), НЕ флагом модуля: armed = флаг И `MAIL_IMAP_*`; флаг
перепроверяется каждый цикл (выключили — suspend и разрыв, включили —
resume). Секреты — только `.env` владельца/песочницы; в контейнер `api` ключи
проводятся явно из `docker-compose.yml` (#577) — иначе compose видит их только
для подстановки и приём молча спит. Включение на проде —
`docs/runbooks/mail-reception.md`. Если подсистема не вооружена, сервис пишет
причину в лог одной строкой на переход (`reportDisarmed`), а не молчит.

- **Мгновенность** (вердикт В4): INBOX выбран постоянно, imapflow сам уходит
  в IDLE и толкает `exists` → дебаунс 2 с → `sync('idle')`. Фолбэк — Job
  Scheduler BullMQ каждые `MAIL_POLL_MINUTES` тем же sync (идемпотентен
  курсором). Реконнект: 5 с → 30 с → 5 мин.
- **Цикл**: status → контроль UIDVALIDITY (смена — полный переобход под
  дедупом) → readonly-lock → UID > lastUid → письмо за письмом. Первый запуск
  ставит курсор на max UID — старое не импортируется (В5). Параллельность:
  in-process мьютекс + `pg_advisory_lock`; горизонтальное масштабирование
  api для приёма запрещено.
- **Сбой приёма не роняет портал** (AUD-018): все фоновые запуски (IDLE-синк,
  проверка соединения по таймеру, реконнект, повтор авторизации) ловят ошибку
  и пишут `error`; глобальный `unhandledRejection` в api/gateway логирует
  причину и продолжает работу (`uncaughtException` по-прежнему фатален).
- **Проблемное письмо не блокирует очередь** (AUD-019): разбор одного письма
  ограничен общим таймаутом, ошибка парсера завершает разбор тем, что успело
  разобраться (`mailParseIssue`). Инфраструктурные сбои (IMAP, MinIO, БД)
  прерывают цикл без сдвига курсора, чтобы не терять письма. Постоянный сбой
  парсинга одного UID после 5 неудач подряд (`POISON_UID_ATTEMPTS = 5 >
FAILURE_THRESHOLD = 3`) создаёт письмо-заглушку с `mailParseIssue`, сдвигает
  курсор и не сбрасывает счётчик сбоев; дубликаты и пропущенные UID также
  фиксируют сдвиг курсора в БД. `mail_message_id` хранится в нормализованном
  виде (без внешних `<...>` и лишних пробелов) для надёжной склейки переписки.
- **Письмо** (`mail-letter-writer.ts`): исходник — temp-файл (размер до
  записи в хранилище); разбор событийный — заголовки раньше вложений, дедуп
  Message-ID ДО записи файлов (гейт: 'end' ждёт решения); тело UTF-8
  (`role=body`), .eml (`role=source`), первый PDF — `main`, inline-картинки с
  `contentId`; письмо + вложения + авто-связь + курсор + outbox
  `letter_received` (≤52 файлов) — одной транзакцией, компенсация файлов при
  отказе. Битое письмо — «Новое» с `mailParseIssue`, без файлов, курсор идёт.
  После коммита у письма с телом — фоновая PDF-копия тела («Основной документ
  письма»): очередь `correspondence-body-pdf` (`mail/body-pdf/`, конвертация
  Gotenberg/Chromium через порт `DOCUMENT_CONVERTER`), файл-вложение
  `role=body_pdf` «Текст письма.pdf» — системный кандидат основного документа
  (главный де-факто, пока `main` не выбран); backfill на старте подхватывает
  старые письма, отказ конвертера — флаг `mailBodyPdfIssue` без падения
  письма.
- **Связи «ответ на»** (`letters/letter-threading.service.ts`): авто по
  In-Reply-To/References (JWZ: ближайший предок, кап 100); подсказка по теме
  «Исх-ГГГГ/N» / «на № N от ДД.ММ.ГГГГ» — только зарегистрированные исходящие;
  подтверждение галочкой (`replyToLetterId`) валидирует свежесть подсказки
  (`LETTER_RELATION_INVALID`).
- **Спам-надгробие**: удаление спама сносит файлы и вложения, строка живёт с
  `deleted_at` и Message-ID — повторный импорт (сброс UIDVALIDITY) мусор не
  возвращает; списки и карточка надгробия не видят.
- **SMTP** (`smtp-outbox.transport.ts`): очередь BullMQ для #464 — 587
  STARTTLS, 4xx ×5 повторов, 5xx — провал сразу с `letter_send_failed`.
- **Уведомления** (модуль notifications): `letter.arrived` держателям
  `correspondence.register` (на каждое почтовое письмо), `mail.sync_failed`
  (≥3 неудач, раз в 24 ч), `letter.send_failed`.
- **Egress Gotenberg (#55, #1264)**: контейнер конвертера вынесен в отдельную
  внутреннюю сеть `nodus_converter_internal` (`internal: true`, без выхода наружу
  и без доступа к ИИ-сервисам `nodus_internal`), в Chromium включён
  `--chromium-disable-javascript=true` и единый allow-list `^(about:|blob:|data:|file:///tmp/)`,
  HTML тела письма дополнительно санитизируется через WHATWG HTML5-парсер `parse5`
  (`sanitizeMailHtmlForPdf`, `scriptingEnabled: false`, итеративный обход AST с лимитами
  сложности `MailHtmlTooComplexError` против AFE-амплификации): вырезаются опасные теги
  (вкл. `xmp`, `plaintext` и все исходные `<meta>`), в `<head>` первым узлом вставляется
  `<meta charset="utf-8">`, в AST очищаются управляющие символы (вкл. `0x1B`), а
  `GotenbergConverterProvider` отправляет `index.html` с UTF-8 BOM и
  `text/html; charset=utf-8`. Также вырезаются `srcset`/`imagesrcset`, CSS в `<style>` и `style="..."`
  очищается fail-closed (`sanitizeCss` с раскрытием backslash-escapes и удалением
  комментариев), ресурсные URL (`src`/`poster`/`background`/`data`/`xlink:href`)
  ограничены локальными растровыми ассетами `img-N.<ext>` и растровым `data:image/*;base64`
  (внешние `http:`/`https:` и SVG/CSS запрещены, для inline `cid:`-ассетов действует
  строгий растровый MIME allow-list), а печатный `<style>` с `background-image:none!important`
  вставляется последним узлом `<head>`.

## Как устроено

- **Письмо — сущность движка** (ADR-0024): тип, маршрут и стадия — plain UUID
  без FK; категория типа `letter`. Адаптер регистрируется DiscoveryService по
  `static readonly workflowCategory = 'letter'`.
- **Уборка значений удалённого атрибута** (#582): событие
  `custom_field.definition_changed` (`change='deleted'`; `scope` упразднён
  #631 — каждый владелец чистит свою таблицу безусловно)
  убирает ключ из `letters.custom_fields` пачками и идемпотентно; мягко
  удалённые письма тоже чистит — восстановление не воскрешает значение.
- **Регистрация — переход** `register` маршрута входящего: окно
  `{kind:'registration'}` + пост-действие `assign_number`. Номер выдаёт движок
  в той же транзакции (`NumberSeriesService`), откат перехода не сдвигает
  счётчик — номеров без пропусков. Формат «Вх-2026/118», год — по
  `COMPANY_TIMEZONE` (Минск).
- **Действия письма без смены статуса** (#633, аудит В1):
  `GET /letters/:id/actions` и `POST /letters/:id/actions/:actionId/press` —
  тот же движок, что у задачи (`availableActions` / `pressAction`, категория
  `letter`), тело `executeActionBodySchema` (окно, обход с причиной). Журнал —
  `transition_records.record_kind = 'action'`, событие
  `correspondence.letter_action_pressed` (история письма и второй канал).
  Раздел «Регистрация» в окне действия запрещён проверкой публикации.
- **Видимость** (`access/letter-access.ts`): зарегистрированное — всем,
  незарегистрированное — держателям `correspondence.register`; невидимое —
  404 без оракула. Той же функцией пользуются мост чата, файлы, дерево связей
  и счётчик CRM. Конфиденциальное письмо (#461) сужает круг до участников
  (регистратор, адресат, участники обсуждения) и держателей
  `correspondence.view_confidential` (по умолчанию ни у кого, даже у
  администратора); списки фильтруются SQL-условием, чужим — 404. При привязке
  письма к закрытому проекту (`visibility = 'secret'`) или переводе открытого
  проекта в закрытый гриф `confidential` включается автоматически, снятие
  грифа для такого письма запрещено, а доступ к письму, поиску и файлам
  ограничивается участниками закрытого проекта (или держателями
  `correspondence.view_confidential`, #2038).
- **Права карточки**: `canEdit` — право регистрации (правка реквизитов, для
  незарегистрированного — заполнение полей по месту в карточке, редизайн #56;
  адресат меняется только до регистрации), `canDeleteSpam` — «Новое» и не
  закрыто, `canJoin` — не участник (канцелярия — любое письмо, остальные —
  только зарегистрированное; у конфиденциального — только регистратор ЭТОГО
  письма или держатель права). `canManageRelations` — право регистрации.
  Приглашение в письмо (`POST /letters/:id/participants`, #440) проверяется
  матрицей `canInviteLetterParticipants(user, row, role)` для
  `role: 'participant' | 'observer'`: на черновике исходящего приглашать
  может только автор; на обычном незарегистрированном — канцелярия; на
  зарегистрированном обычном — канцелярия (для `participant` и `observer`) или
  ответственные (для `observer`); на конфиденциальном письме — для
  `participant` канцелярия вправе приглашать только как регистратор этого
  письма, с правом `correspondence.view_confidential`, либо до регистрации
  (на входящем или подписанном исходящем), а для `observer` — ответственные по
  письму (адресат, расписавший, исполнитель, автор исходящего) или держатель
  `correspondence.view_confidential` (канцелярия без этого права `observer` не
  приглашает). В секретный проект нельзя присоединиться или пригласить
  не-участника проекта; после создания первого поручения проект письма
  блокируется (`projectLocked`) и в `PATCH`, и в резолюции. Сервер — истина (I8), веб прячет недоступное.
- **Связи писем** (#461): `letter_relations` двух видов — `reply_to` («ответ
  на», авто по почтовой цепочке #56 и ручная канцелярией) и `nested_in`
  («вложено в», матрёшка). Частичные unique «одна связь каждого вида»,
  CHECK самосвязи; цикл запрещён — транзакционный advisory lock графа +
  рекурсивный SQL CTE `reaches` и `FOR UPDATE` пары писем (порядок по id).
  Повтор той же цели идемпотентен, другая цель — 422 `already_linked` или
  `replace` (delete+insert; замена `reply_to` от конфиденциального родителя
  доступна только с `correspondence.register`), снятие — 204 идемпотентно.
  Дерево «ёлочки» (`GET /letters/:id/tree`) — вверх до корня (кап 64 + защита
  `visited`), вниз DFS (глубина 8, узлов 200, `truncated`); невидимые узлы
  исключаются молча, невидимый промежуточный скрывает поддерево.
- **Приложенные письма** (#461): `letter_attached_refs` — строки «№ +
  организация (контрагент или текст с листа) + дата» конверта-матрёшки;
  ввод при регистрации и PATCH в карточке (набор целиком, история —
  счётчиком), поиск реестров находит по номеру любого приложенного
  (`attachedRefs.some.number contains`). Вложения-файлы сюда не входят.
- **Личный признак «просмотрено»** (редизайн #56, #1416): `letter_views` (письмо +
  сотрудник), `POST /letters/:id/view` — 204 без аудита и события (обновляет
  `viewed_at`, гасит серую точку участника/наблюдателя); список несёт `viewed`
  для текущего сотрудника, карточка — всегда true. `GET /letters/counters` отдаёт
  4-уровневые `buckets`, `newBuckets`, `incomingBuckets`, `outgoingBuckets` и `overdue`
  (пороги `COUNTER_THRESHOLDS`).
- **Файлы** — plain UUID модуля files (I3): метаданные через
  `FILE_OBJECT_READER`, запись через `FILE_STORAGE`, отдача — подписанные
  ссылки `SignedUrlService` после проверки видимости. Роли: `main` (документ
  вкладки «Письмо»), `body` (HTML/текст почты — хранится для PDF-конвертации,
  в продукте не показывается), `body_pdf` (PDF-копия тела — единственная
  видимая форма текста, «Основной документ письма» #56, роль неизменна),
  `attachment`, `source` (.eml, #56). Файлы писем неизменяемы
  (`canEdit:false` в реестре доступа файлов).
- **Основной документ** («Основной документ письма» #56): канцелярия выбирает
  звёздочкой файл-кандидат до регистрации — `POST /letters/:id/main-document`
  (идемпотентен; заморозка после регистрации — `LETTER_NOT_EDITABLE`);
  выбранный файл становится `main`, прежний — приложением, PDF-копия тела
  остаётся `body_pdf` и становится главным де-факто. Регистрация требует
  выбор, когда кандидаты есть (422 `mainDocument`), — номер присваивается
  документу. Смена фиксируется историей (`letter_updated`, поле
  `mainDocument`).
- **Чат письма** — модуль chat по событиям `correspondence.*`: состав
  (адресат + участники, регистратор не входит — В2) читается портом
  `LETTER_CHAT_READER` — чистые наблюдатели (`observer` без других активных
  ролей) входят без звука (`muted: true`), как в задачах (#440). Блок
  `letter_transition` пишется по `letter_stage_changed`. Внутреннее обсуждение
  незарегистрированного письма (редизайн #56): `POST /letters/:id/join`
  канцелярией «начинает» его, `POST /letters/:id/participants` принимает
  `role: 'participant' | 'observer'` (#440, права по матрице
  `canInviteLetterParticipants`); владелец до регистрации — создатель (первый
  участник), состав переживает регистрацию — владелец становится адресатом.
  Для подсказки приглашения упомянутых не-участников из чата порт даёт метод
  `LETTER_CHAT_READER.canInviteObservers(letterId, viewer)` (видимость +
  `canInviteLetterParticipants(..., 'observer')`, #440).
- **Спам** удаляется физически только из «Новое» (Р12): письмо, вложения,
  объекты хранилища (после коммита, best-effort); в аудит — только id.

## Формулы ячеек атрибутов (#632)

- **Мутации — у владельца хоста** (I3, Р10): `LetterFormulaController`
  (`GET/PUT/DELETE /letters/:id/custom-fields/:fieldId/formula`, отдельный
  контроллер — карточка писем уже на пределе размера файла, как у связей).
  DELETE идемпотентен: без ячейки — no-op, значение и `formula_changed`
  не трогаются (#658).
  Чтение — видимость письма, мутации — `canEdit` письма (право регистрации);
  невидимое письмо — 404 без оракула. Своя формула живёт в `formula_cells`
  (ядро custom-fields, порт `FORMULA_CELLS`).
- **Значение пишет штатный писатель письма** (`letters/letter-fields.writer.ts`,
  Р4): merge ключа `custom_fields` под локом строки, проверка порта реестра в
  режиме `trusted` (значения-источники уже отфильтрованы Р7), событие хоста —
  `correspondence.letter_updated` с ключами `cf.<id>` (существующий payload).
  Пустой результат события не эмитит — каскад затухает (Р8). Адресное
  `custom_field.formula_changed` (O4) уходит с `audience` круга видимости
  письма (участники + регистратор + адресат + автор).
- **Формульная ячейка руками не пишется** (#660): значение в атрибут со своей
  формулой или формулой типа — 422 `FORMULA_CELL_LOCKED`; окно регистрации
  такие поля молча пропускает. Снятие формулы очищает вычисленное значение.
- `PATCH /letters/:id`
  (`LettersMutationService.update`) и окно регистрации (`LetterFormApplier`,
  только ключи, реально переданные окном). Пересчёт ячеек письма выполняется
  синхронно в tx PATCH — ответ мутации несёт свежие формульные значения.
- **Пересчёт** (`events/letter-formula-recalc.handler.ts`,
  `events/letter-formula-source.handler.ts`, `events/letter-formula-registry.handler.ts`, Р4):
  `letter_updated` — значения атрибутов (`cf.<id>`) и системные поля (тема,
  номер, даты, корреспондент: ячейки письма пересчитываются всегда);
  `letter_registered` — окно регистрации пишет реквизиты без `letter_updated`;
  `custom_field.definition_changed` — `companyValue` и удаление атрибута
  (`attr_number`). Запись ячеек батчится с `SAVEPOINT`-изоляцией сбоев.
  Тяжёлые волны очистки материализованных `formula_cells` и `default_formula`
  при смене видимости проекта (`project.updated`), смене типа/конфиденциальности
  задачи (`task.updated`/`task.type_changed`), смене видимости типа процессов
  (`workflow.type_updated`), смене прав/архивации реестра (`registry.updated`/
  `registry.archived`) и обновлении производственного календаря (`calendar.work_calendar_changed`, `LetterWorkCalendarFormulaHandler`, #2061) выполняются в BullMQ-очереди `letter-formula-recalc`
  (`events/letter-formula-recalc.queue.ts` + `worker.ts`, `concurrency: 1`,
  партии по 25 писем).
- **DTO карточки**: `customFieldFormulas` (`stateFor`, Р9) — значок fx и бейдж
  ошибки; значения формулы типа/вида считаны на чтении и наложены поверх
  хранимых ДО гидратации ссылок (Р6). В `LetterListItem` поля нет — контракт
  списка его не несёт (атрибутные колонки списка писем — #435).
- **Порт `LETTER_FORMULA_VALUES`**: значения атрибутов + системные поля письма
  (`subject`, `regNumber`, `regDate`, `receivedAt`, `correspondent`,
  `theirNumber`, `theirDate`), место — тип процесса письма; надгробие спама и
  невидимое актору письмо источником не бывают. Письма в выборки агрегатов не
  входят (В1) — порт отдаёт одну запись.

## Где создаётся (#665)

- Письмо регистрируется без проекта всегда; когда проект указывают
  (регистрация или правка карточки), `LetterFieldsValidator` проверяет, что тип
  письма разрешён в типе этого проекта — та же связь `process_types.config.creation`,
  что у задач (ADR-0041 п.9). Отказ — 422 `PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT`.
  Тип письма не меняется, поэтому проверка нужна только при привязке проекта.

## Резолюция и поручения (#463)

- **Реквизиты резолюции** — колонки письма `executor_id` (исполнитель
  письма — кому руководитель поручил расписать поручения), `resolver_id`
  (расписавший — закрывает только он) и `resolution` (текст резолюции);
  срок один — `response_deadline`. Пишет только
  `letters/letter-resolution.writer.ts` (`apply`): люди — действующие
  сотрудники (иначе 422 `VALIDATION_FAILED` с `details.userIds`), адресат
  очищенным не бывает, проект после первого поручения — только чтение (422
  с `details.field = 'project'`), до этого — та же проверка привязки, что у
  регистрации и PATCH (#665). События — одно `letter_updated` на скалярные
  реквизиты (`resolution`, `executorId`, `resolverId`, `addresseeId`,
  `responseDeadline`, `projectId`) и одно `letter_participants_changed` на
  смену состава наблюдателей/получателей; без изменений — ни записи, ни
  событий.
- **Роли письма** (`workflow/letter-role-people.ts`) — один словарь для
  `subject()` адаптера, людей шагов и держателей: `registrar`, `addressee`,
  `executor`, `resolver`, `participant`, `observer`, `reader` и `author`
  (только у исходящих). Строки `letter_participants` — по строке на роль:
  `participant | observer | reader | task` (последняя — производная, см.
  «Круг поручений»).
- **Окно перехода с разделом «Поля»**: `applyForm` адаптера пишет
  `resolution/executorId/deadline/projectId/observerIds/readerIds/addresseeId`
  писателем реквизитов и `customFields` штатным писателем значений письма;
  задачные поля (`description`, `assigneeId`, `plannedMinutes`) — 422
  `WORKFLOW_TRANSITION_FORM_INVALID` с `unexpected`. Порядок — сначала
  раздел «Регистрация», затем «Поля» (дифф считается по свежей строке).
- **Шаг «Изменить поля»** (`letter-step-target.ts`): срок (`deadline`) и
  системные поля шага (`resolution/executor/resolver/addressee`) — тем же
  писателем; приоритет — отказ 422 (у письма его нет).
- **Факты гейтов**: `deadline` — срок письма, `filledFields` — заполненность
  полей категории (`resolution`, `executor`, `project`, `readers`,
  `addressee`) для проверок окна и правил.
- **DTO карточки**: `executor`, `resolver` (ссылки, как адресат),
  `resolution`, `observers`/`readers` (ссылки по строкам ролей),
  `projectLocked` — из письма уже созданы поручения. `awaiting` — проекция
  держателей (#463), `press` — раунд сбора отметок (`WORKFLOW_PRESS.viewForRecord`,
  #463; управлять сбором может расписавший или канцелярия).
- **`GET /letters/:id/assignments`** (`letterAssignmentsSchema`): поручения
  письма — задачи из `record_origins` через порт `TASK_ORIGIN_READER` с
  видимостью смотрящего (чужие конфиденциальные не показываются);
  `closed` — сколько с итогом, `spentMinutes` — сумма часов с подзадачами по
  видимым. Невидимое письмо — 404 без оракула.
- **Круг поручений** (`events/letter-assignment-members.handler.ts`):
  `task.created/assigned/participants_changed/deleted` → источник задачи —
  письмо → роль `task` пересобирается `participantsOfCreated` (постановщик,
  ответственный, соисполнители, наблюдатели) в транзакции; состав
  изменился — `letter_participants_changed`. Идемпотентно, таблиц задач
  обработчик не читает (I3).

## Держатели «требует моего действия» (#463, ADR-0026 п.2)

- **Что это.** От кого сейчас ждут кнопку у письма — люди ролей кнопок-
  переходов «действие» текущего статуса (условие `role_in`) плюс ожидающие
  отметки сбора; условие «право» держателя не даёт. Считает движок
  (`WORKFLOW_ENGINE.awaiting`, люди ролей — метод адаптера `peopleOfRoles`),
  модуль писем только хранит результат в `letter_action_holders`
  (письмо + сотрудник, PK пары, индекс «сотрудник, письмо»). Карточка отдаёт
  `awaiting` (ссылки сотрудников), журнал и счётчик «требует моего действия»
  (#465) читают ту же таблицу — одна правда.
- **Кто держателем не бывает.** Уволенный (`filterActiveUserIds` при
  пересчёте), наблюдатель и участник обсуждения без кнопки, исполнитель
  поручения: «+ Поручение» на «В работе» — действие без смены статуса, оно
  держателя не даёт. Итоговые статусы кнопок-действий не имеют — держателей
  нет.
- **Пересчёт** (`letters/letter-holders.service.ts`) идемпотентен: набор
  заменяется диффом, на неизменном письме не пишется ни строки; удалённое
  письмо (надгробие спама) очищается. Триггеры
  (`events/letter-holders.handler.ts`): события письма — приём, регистрация,
  стадия, правка реквизитов, участники, нажатие действия, сбор отметок,
  удаление (своя транзакция на событие); публикация маршрута
  `workflow.published` категории `letter` — все живые письма маршрута пачками
  по 25 (keyset по id, своя транзакция на пачку). Повтор доставки
  at-least-once ничего не меняет.
- **Ожидающие отметки** (`pressWaiting` адаптера) — тоже держатели: кто ещё
  не нажал «Ознакомлен» (у раунда «по очереди» — только первый), ждёт кнопку;
  завершённый раунд ждущих не даёт. Читается портом `WORKFLOW_PRESS` — таблиц
  раундов письмо не знает (I3).

## Сбор отметок «Кнопку жмут несколько» (#463)

- **Цикл — в движке** (`workflows/press/*`, ADR-0025): раунд, кворум, savepoint-
  переход с `pressCompletion`, снятие уволенных. Письмо даёт хост категории
  `LetterPressHost` (`pressCategory = 'letter'`, DiscoveryService): блокировка
  строки письма, право управлять сбором, люди источников, видимость письма
  (регистрация и конфиденциальность), события `correspondence.letter_press_*`.
  Личных эффектов сдачи у письма нет (ни времени, ни итога карточки) — отметка
  живёт в `press_entries`.
- **Право управлять** (возврат/снятие): расписавший письмо или держатель
  `correspondence.register`.
- **Источники** — роли письма (`role` через `letterRolePeople`: адресат,
  исполнитель письма, расписавший, участники, наблюдатели, получатели
  ознакомления), атрибут «Сотрудник(и)» (`field`), общие «Сотрудники» и «Все
  сотрудники»; `coexecutors`/`assignee_and_coexecutors` у письма нет — проверка
  публикации отвечает `press_source_invalid` (им же — коллективная кнопка из
  стадии до регистрации: `systemState: 'backlog'`).
- **Видимость** (`visibleOnly`) — полная `canViewLetter` с РЕАЛЬНЫМИ правами
  участника (держатели права читаются портом ролей пачкой): незарегистрированное
  письмо пускает в раунд только держателей `correspondence.register`,
  конфиденциальное — круг письма и держателей
  `correspondence.view_confidential`. Иначе push раскрывал бы существование
  письма и делал вечный кворум из тех, кто карточку открыть не может.
- **Состав участников** согласуется с открытым раундом как у задач (#434):
  добавленный наблюдатель/получатель ознакомления и человек круга поручений
  входят в раунд отметкой «ждём» (`WORKFLOW_PRESS.syncAdded`), а снятие через
  окно «Поля» при открытом сборе ждёт его завершения — 409
  (`assertCanRemove`).
- **Раунд стартует** при входе письма в стадию с коллективной кнопкой
  (`applyStage` адаптера), при переносе стадии и при публикации маршрута
  (`liveIdsInStages` + `openTransitionIdsForWorkflow`/`openRecordsForWorkflow`
  хоста).
- **Контроллер** `/letters/:id/press/submit|withdraw|return|exclude` —
  `LetterPressController`: видимость письма (невидимое — 404 без оракула),
  идемпотентность, аудит `correspondence.letter_press_*`, ответ
  `executeLetterTransitionResultSchema` (карточка + кнопки). Незарегистрированное
  письмо после кворума могло уйти из круга видимости нажавшего — ответ несёт
  снимок карточки (200), а не 404 после уже выполненного перехода.
- **События** (`letter-press-events.ts`): `letter_press_updated` (карточка
  перечитывает `press`), `_started`, `_submitted`, `_returned`,
  `_completion_blocked`. Адресаты — круг письма и участники раунда; «Все
  сотрудники» — broadcast без персональных уведомлений о старте; блокировка
  кворума адресуется расписавшему.

## Запреты

- Не импортировать модули `workflows`, `chat`, `files`, `crm`, `dictionaries`
  напрямую — только порты-модули (`WorkflowsPortsModule`,
  `CorrespondencePortsModule`, …) и события.
- Не менять контракты `@nodus/contracts` ради удобства сервера: они
  заморожены UI-пакетом.
- Не писать в чужие таблицы: `letters`, `letter_attachments`,
  `letter_participants`, `letter_views` — только через `LettersRepository`.
- Тяжёлую работу (PDF-производные) — не в HTTP-запросе: очередь модуля files.

## Что дальше

#56 — приём почты (`source='mail'`, `source`-вложения, HTML в UTF-8),
#463 — резолюция и поручения, #464 — исходящие и их нумерация,
#465 — реестры и счётчики, #462 — архивы, #453 — граф связей на холсте.

## Списки с расширением (#435, #1319)

`GET /letters` принимает `?filter=&sort=&group=&totals=` и универсальные
фильтры `?filterTree=&viewId=` (JSON в query-параметрах): тот же
ext-конвейер, что у задач — `LettersExtService`/`LettersExtRepository`
(`letterFilterSqlSpec`, `SAVED_VIEW_READER`, `FILTER_ACTOR_RESOLVER`),
видимость ящика и конфиденциальности — SQL-эквивалент `boxWhere` +
`confidentialityWhere` с учётом `hiddenProjectIds` (секретные проекты) и
предварительной проверкой видимости ссылочных атрибутов `cf.*` через
`CUSTOM_FIELD_REGISTRY.refsMany` (как в списке, так и в выгрузке CSV).
Эндпоинт `GET /api/v1/letters/stages` (`LettersController.stages` →
`LettersQueryService.stages`) возвращает каталог живых стадий процессов
категории `letter` из `PROCESS_CATALOG_READER` для фильтра списка. Системное
поле `sentAt` писем — дата документа корреспондента (`their_date`). Строки
выгрузки CSV — `ports/letter-list-export-source.provider.ts` (порт views,
также поддерживает `filterTrees`). Сохранённые настройки видов — модуль `views`.

## Исходящие письма (#464)

- **Маршрут `OUTGOING_WORKFLOW` (`modules/workflows/catalog/system-catalog-letters-outgoing.ts`)**:
  9 стадий (`draft` → `on_approval` → `on_signature` → `on_registration` → `ready_to_send` → `sending` → `sent`, а также `cancelled` и `annulled`). Замок каталога с `outgoing` снят (`letter-lock.ts`).
- **Чистота ядра**: в `workflows` нет доменных слов «подписант»/«согласование». Согласование (`quorum: 'all'`) и подпись (`quorum: 'any'`) работают через общий механизм `press` и атрибуты типа `users` (`OUTGOING_FIELD_IDS.approvers`, `OUTGOING_FIELD_IDS.signers`), а список подписантов компании — через глобальный атрибут `OUTGOING_FIELD_IDS.companySigners`. Возврат автору использует универсальное условие ядра `kind: 'press_participant'`.
- **Создание и ответ (`POST /letters/outgoing`, `LettersOutgoingService`)**:
  доступно любому сотруднику с правом создания типа в каталоге; при ответе на зарегистрированное входящее наследуются корреспондент, контакт, проект, тема «На № … от …», связь `reply_to` и обязательная конфиденциальность. Применяется опубликованная `creation`-форма типа.
- **Файлы и заморозка (`POST/DELETE /letters/:id/attachments`, `LettersAttachmentsService`, `LetterFileAccess`)**:
  в «Черновике» (`backlog`) автор и участники обсуждения (`role='participant'`) загружают/заменяют основной документ, приложения и правят Word в ONLYOFFICE; после выхода из черновика файлы замораживаются (`immutable: true`) и проверяется готовность PDF-копии (`LETTER_PDF_NOT_READY`); после регистрации бумажной подписи канцелярия загружает скан (`role='signed_scan'`).
- **Секции окон и отправка (`LetterOutgoingFormApplier`, `LetterOutgoingMailService`, `SmtpOutboxTransport`)**:
  поддержаны секции `confirm_actor`, `delivery_mail` и `delivery_other`. Низкоуровневый SMTP-транспорт с таймаутами, санитизацией CRLF и защитой вне `production` (`MAIL_SMTP_MODE=stub` / `MAIL_TEST_REDIRECT`) переиспользуется из общего слоя `apps/api/src/core/mail/` (`SmtpClientFactory`, #991) при сохранении независимого профиля делового ящика (`MAIL_SMTP_*`, флаг `mail-reception`) и BullMQ-очереди `correspondence-mail-outbox`. После успеха/провала SMTP воркер системно переводит письмо в «Отправлено» или возвращает в «Готово к отправке» с записью `sendError`.
- **Уведомления (`modules/notifications/events/letter-events.handler.ts`)**:
  канцелярии на стадии «На регистрацию», расписавшему входящего при регистрации ответа (`Ответ: Исх-…`), автору при отправке и участникам сборов (`LETTER_PRESS_STARTED` / `LETTER_PRESS_RETURNED`).

## Журналы писем и счётчики (#465)

- **Счётчики `GET /letters/counters` (`LettersController` / `LetterCountersService` / `LetterCountersRepository`)**:
  отдаёт `{ actionRequired, newIncoming, incomingActionRequired, outgoingActionRequired }` для текущего сотрудника по единому SQL-предикату `requiresMyActionSql` (`letter-journal-sql.ts`), который также используется пресетом `preset=action_required` и сортировкой по умолчанию «мои сверху» (`LettersExtRepository.defaultJournalPage`).
  В `actionRequired` входят: (1) письма из `letter_action_holders` (кнопки ролей и активные сборы отметок); (2) неразобранные входящие (`newIncoming`) и исходящие в `on_registration`/`ready_to_send` для держателей `correspondence.register`.
- **Пресеты, фильтры и видимость проектов (`letter-journal-sql.ts`, `letter-list-sql-context.ts`, `LettersExtService`)**:
  7 серверных пресетов (`action_required`, `unanswered`, `awaiting_my_close`, `mine`, `overdue`, `confidential`, `closed_unregistered`), фильтр по портфелю `portfolioId` через порт `ProjectReader.visibleProjectIdsInPortfolio`, маскировка секретных проектов (`ProjectReader.viewScopeFor` -> `hiddenProjectIds`) в `projectId`, `group`/`totals` и `scope.project`, сортировка по `regNumber` через хронологию `COALESCE(registered_at, received_at)`, 19 системных полей + числовые итоги `sum` по `assignmentsCount` и `spentMinutes`.
- **Денормализованные колонки поручений и увольнение (`LetterAssignmentStatsHandler`, `LetterHoldersUserDeactivatedHandler`)**:
  события задач (`task.created/stage_changed/deleted/time_logged`) пересчитывают колонки `assignments_total`, `assignments_closed`, `assignments_spent_minutes` через порт `TaskOriginReader.statsForSource`/`rootLetterOriginOf`; при деактивации пользователя очищаются его строки `letter_action_holders` с событием `correspondence.letter_holders_changed`.
- **Индикатор непрочитанного чата (`ChatMembershipReader.unreadLetterIds`)**:
  строки журналов несут флаг `hasUnreadChat` (непрочитанные сообщения других авторов в беседе письма).
- **Экспорт CSV журналов (`LetterListExportSource`, `ListExportService`)**:
  выгрузка принимает `letterJournal` (`letterJournalExportParamsSchema`: `box`, `preset`, `search`, `counterpartyId`, `projectId`, `portfolioId`, `stageId`, `addresseeId`, `executorId`, `resolverId`, `authorId`, `receiptMethodId`, `sendMethodId`, `regDateFrom/To`, `deadlineFrom/To`, `confidential`) и выгружает ровно отфильтрованную выборку текущего журнала с учётом конфиденциальности и скрытых проектов.
- **Адресный realtime (`LetterAudienceService`, `apps/gateway/src/route-envelope.ts`)**:
  события писем не уходят неконтролируемым broadcast-ом: для конфиденциальных и дорегистрационных писем рассылается строго вычисленный `audience`; публичные события помечаются служебным `realtimeBroadcast: true` (не конфликтует с доменным `broadcast` раундов `letter_press_*`). Шлюз сужает клиентский payload всех `correspondence.*` строго до `{ letterId }`, исключая утечку доменных полей (`projectId`, `changes`, `replyToLetterId`) в `PRESENCE_ROOM`.
- **Поисковая проекция (`search/letter-search-source.provider.ts`, #952, #1395)**: помимо рег. номера, темы, номеров связей и имен/OCR вложений (кроме конфиденциальных), индексирует безопасные не-ссылочные кастомные атрибуты письма (`CUSTOM_FIELD_REGISTRY.extractSearchableAttrs` лениво через `ModuleRef`).
