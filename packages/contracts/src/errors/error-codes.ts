/**
 * Коды ошибок API (канон — `docs/architecture/api-conventions.md`).
 *
 * Системные коды обязательны к единому использованию всеми механизмами
 * (фильтр ошибок, пайпы, гварды, rate-limit). Доменные коды добавляются
 * модулями по маске `MODULE_REASON` (`TASK_INVALID_STAGE_TRANSITION`).
 * Каталог только расширяется: переименование кода ломает клиентов (i18n по
 * коду, I15). До пилота переименования допустимы решением владельца —
 * `TASK_TYPE_*` → `PROCESS_TYPE_*` в #428 (ADR-0024).
 */
export const ErrorCode = {
  /** zod/валидация входа; details.issues — список нарушений. */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** Нет или просрочена аутентификация. */
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  /** Нет права (RBAC). */
  FORBIDDEN: 'FORBIDDEN',
  /** Сущность не найдена / нет доступа. */
  NOT_FOUND: 'NOT_FOUND',
  /** Конфликт состояния (в т.ч. идемпотентность с иным payload). */
  CONFLICT: 'CONFLICT',
  /** Превышен лимит запросов. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** Непредвиденное (без деталей наружу). */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** Тело запроса или файл больше лимита (multipart, bodyLimit). */
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  /** Content-Type запроса маршрут не поддерживает. */
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',

  // Доменные коды модулей (маска MODULE_REASON):
  /** Неверный email или пароль (без уточнения — защита от перебора учёток). */
  AUTH_INVALID_CREDENTIALS: 'AUTH_INVALID_CREDENTIALS',
  /** Сессия отозвана, просрочена или refresh-токен скомпрометирован (reuse). */
  AUTH_SESSION_INVALID: 'AUTH_SESSION_INVALID',
  /** Учётка существует, но приглашение ещё не принято (#101) — вход до
   *  активации; отдельный код осознанно (решение владельца, В10). */
  AUTH_ACCOUNT_NOT_ACTIVATED: 'AUTH_ACCOUNT_NOT_ACTIVATED',
  /** Пользователь без роли `admin` пытается включить режим администратора (#2018) — 403. */
  AUTH_ADMIN_MODE_FORBIDDEN: 'AUTH_ADMIN_MODE_FORBIDDEN',
  /** Запрос на включение режима администратора пришёл вне доверенной сети/VPN (#2018) — 403. */
  AUTH_ADMIN_MODE_NETWORK_DENIED: 'AUTH_ADMIN_MODE_NETWORK_DENIED',
  /** Режим администратора истёк, выключен, отозван или сеть/VPN сменилась (#2018) — 401. */
  AUTH_ADMIN_MODE_EXPIRED: 'AUTH_ADMIN_MODE_EXPIRED',
  /** Попытка выдать через API/UI право серверного надзора (`SERVER_MANAGED_PERMISSIONS`, #2018) — 403. */
  ROLE_PERMISSION_SERVER_MANAGED: 'ROLE_PERMISSION_SERVER_MANAGED',
  /** Пользователь с таким email уже существует. */
  DIRECTORY_EMAIL_TAKEN: 'DIRECTORY_EMAIL_TAKEN',
  /** Ссылка оргструктуры на несуществующий/неактивный объект или чужой вид
   *  структуры (руководитель, подразделение, должность) — 400, details.field. */
  DIRECTORY_REFERENCE_INVALID: 'DIRECTORY_REFERENCE_INVALID',
  /** Удалить должность нельзя (409, #768): `details.reason = 'holders'` — на
   *  должности есть сотрудники, включая уволенных (`details.holders`). */
  DIRECTORY_POSITION_IN_USE: 'DIRECTORY_POSITION_IN_USE',
  /** Должность с таким названием уже есть в справочнике (409, #768):
   *  сравнение без учёта регистра, `details.positionId` — существующая строка. */
  DIRECTORY_POSITION_EXISTS: 'DIRECTORY_POSITION_EXISTS',
  /** Сотрудник пытается уволить сам себя (#923) — 409; правило бизнес-логики,
   *  а не RBAC: кнопка скрыта в UI, но сервер обязан отказать. */
  DIRECTORY_SELF_DEACTIVATE: 'DIRECTORY_SELF_DEACTIVATE',
  /** Администратор пытается выпустить себе ссылку сброса пароля (#101) — 409:
   *  сброс через ссылку — действие над ДРУГИМ сотрудником; себе — смена
   *  пароля в профиле. Кнопка скрыта в UI, сервер обязан отказать (I8). */
  DIRECTORY_SELF_RESET: 'DIRECTORY_SELF_RESET',
  /** Новый email после нормализации совпадает с текущим логином сотрудника (#2043) — 409. */
  DIRECTORY_EMAIL_UNCHANGED: 'DIRECTORY_EMAIL_UNCHANGED',
  /** Управленческое подразделение пытаются открепить в корень (#982) — 409:
   *  корень структуры один (главная карточка компании), обычное подразделение
   *  меняет родителя, но не теряет его. Юридическая структура — можно.
   *  details.id — подразделение. */
  DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN: 'DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN',
  /** Удаление юридического подразделения запрещено (#881) — 409: юр. структура
   *  формальная и в управленческом удалении не участвует. details.id — узел. */
  DIRECTORY_DEPARTMENT_LEGAL_FORBIDDEN: 'DIRECTORY_DEPARTMENT_LEGAL_FORBIDDEN',
  /** Токен приглашения/сброса неизвестен, просрочен или отозван (#101) — 400:
   *  один код на все причины, чтобы не выдавать состояние токена. */
  INVITATION_INVALID: 'INVITATION_INVALID',
  /** Почта на странице принятия не совпадает с приглашением (#101) — 400. */
  INVITATION_EMAIL_MISMATCH: 'INVITATION_EMAIL_MISMATCH',
  /** Ссылка уже использована (#101) — 409; отдельный код, чтобы UI объяснил. */
  INVITATION_ALREADY_USED: 'INVITATION_ALREADY_USED',
  /** Токен сброса пароля неизвестен/просрочен/использован (#101) — 400. */
  PASSWORD_RESET_INVALID: 'PASSWORD_RESET_INVALID',
  /** Удаление единственной личной стадии «Моего плана» запрещено (ADR-0008). */
  TASK_LAST_STAGE: 'TASK_LAST_STAGE',
  /** Перехода в целевую стадию нет в маршруте или условия «кто» не пройдены
   *  (ADR-0020; общий код движка любой категории — с #55, O7). */
  WORKFLOW_TRANSITION_NOT_ALLOWED: 'WORKFLOW_TRANSITION_NOT_ALLOWED',
  /** Гейт DoR/DoD не пройден; details.reasons — TransitionBlockReason[] (ADR-0020). */
  WORKFLOW_TRANSITION_BLOCKED: 'WORKFLOW_TRANSITION_BLOCKED',
  /** Введённое в окне перехода не совпало с настройкой кнопки: лишний или
   *  пропущенный обязательный раздел; details — { transitionId, missing[], unexpected[] } (#380). */
  WORKFLOW_TRANSITION_FORM_INVALID: 'WORKFLOW_TRANSITION_FORM_INVALID',
  /** Обход гейта без причины или без права task.override_gate. */
  WORKFLOW_OVERRIDE_REASON_REQUIRED: 'WORKFLOW_OVERRIDE_REASON_REQUIRED',
  /** Обход проверки запрещён настройкой (#635): mode=forbidden не пускает
   *  никого, даже обладателей task.override_gate. */
  WORKFLOW_GATE_OVERRIDE_FORBIDDEN: 'WORKFLOW_GATE_OVERRIDE_FORBIDDEN',
  /** Пост-действие «Присвоить номер», а у типа нет серии номеров (#55, Р2). */
  WORKFLOW_NUMBERING_NOT_CONFIGURED: 'WORKFLOW_NUMBERING_NOT_CONFIGURED',
  /** Родитель задачи образует цикл (задача — предок самой себя). */
  TASK_PARENT_CYCLE: 'TASK_PARENT_CYCLE',
  /** Остановка таймера, который не идёт (старт нового сам останавливает старый). */
  TASK_TIMER_NOT_RUNNING: 'TASK_TIMER_NOT_RUNNING',
  /** Запуск или возобновление живого таймера в задаче вне статуса «В работе» (409; #1974). */
  TASK_TIMER_STAGE_NOT_ACTIVE: 'TASK_TIMER_STAGE_NOT_ACTIVE',
  /** Дата трудозатрат позже сегодняшнего дня компании (422; #1374). */
  TASK_TIME_DATE_IN_FUTURE: 'TASK_TIME_DATE_IN_FUTURE',
  /** Файл задачи превышает предел 200 МиБ (413; #495). */
  TASK_ATTACHMENT_TOO_LARGE: 'TASK_ATTACHMENT_TOO_LARGE',
  /** Превышен предел числа файлов задачи (20 файлов; 409; #495). */
  TASK_ATTACHMENT_LIMIT: 'TASK_ATTACHMENT_LIMIT',
  /** Нельзя добавлять или удалять файлы в закрытой задаче (409; #495). */
  TASK_CLOSED_ATTACHMENTS: 'TASK_CLOSED_ATTACHMENTS',
  /** Публикация маршрута: версия ушла вперёд (409; ADR-0021, #378). */
  WORKFLOW_VERSION_CONFLICT: 'WORKFLOW_VERSION_CONFLICT',
  /** Документ маршрута не проходит проверки; details.problems — WorkflowProblem[] (#378). */
  WORKFLOW_INVALID: 'WORKFLOW_INVALID',
  /** У архивируемых стадий есть задачи, а перенос не задан; details.stages — [{ stageId, count }] (#378). */
  WORKFLOW_MIGRATION_REQUIRED: 'WORKFLOW_MIGRATION_REQUIRED',
  /** Шаг кнопки не выполнился (#634): нажатие откатано целиком; `details` —
   *  `StepFailureDetails` (номер и вид шага, причина, видимая запись; 409). */
  WORKFLOW_STEP_FAILED: 'WORKFLOW_STEP_FAILED',
  /** Системный тип процесса нельзя архивировать (#378, #428); типы и
   *  маршруты писем до #463/#464 — только просмотр: details.reason =
   *  'letter_catalog' (#55, Р4). */
  PROCESS_TYPE_SYSTEM_LOCKED: 'PROCESS_TYPE_SYSTEM_LOCKED',
  /** Доступ к типу процесса закрыт (#432, Р6): не видит (`view`), не создаёт
   *  (`create`) или тип скрыт от создания (`not_creatable`); details — { typeId, reason }. */
  PROCESS_TYPE_FORBIDDEN: 'PROCESS_TYPE_FORBIDDEN',
  /** Не заполнены обязательные при создании поля формы типа (#432, Р5);
   *  details — { typeId, fields, reason: create|clear }. */
  PROCESS_TYPE_FIELDS_REQUIRED: 'PROCESS_TYPE_FIELDS_REQUIRED',
  /** В форме создания передана дата раньше «сегодня компании» (#437);
   *  details — { typeId, fields, minDate }. */
  PROCESS_TYPE_DATE_IN_PAST: 'PROCESS_TYPE_DATE_IN_PAST',
  /** Скрытое значение формы стало недействительным — уволенный сотрудник,
   *  удалённый вариант (#432, Р4); details — { typeId, fields }. */
  PROCESS_TYPE_PRESET_INVALID: 'PROCESS_TYPE_PRESET_INVALID',
  /** Привязка неверна (#631, Р3): архивный тип процесса или привязка у
   *  глобальной переменной; details — { targetKind, targetId } (неизвестная
   *  цель — 404, чтобы не раскрывать чужие справочники). */
  CUSTOM_FIELD_BINDING_INVALID: 'CUSTOM_FIELD_BINDING_INVALID',
  /** Название типа процесса уже занято живым типом (#378, #428). */
  PROCESS_TYPE_NAME_TAKEN: 'PROCESS_TYPE_NAME_TAKEN',
  /** Тип процесса нельзя создать в проекте этого типа проекта (#665);
   *  details — { typeId, projectTypeId }. */
  PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT: 'PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT',
  /** Тип создаётся только в проекте, а проект не выбран (#665);
   *  details — { typeId }. */
  PROCESS_TYPE_PROJECT_REQUIRED: 'PROCESS_TYPE_PROJECT_REQUIRED',
  /** Тип создаётся только в папке определённого вида: папки нет или вид
   *  другой (#665); details — { typeId, kindId, nodeId }. */
  PROCESS_TYPE_FOLDER_KIND_REQUIRED: 'PROCESS_TYPE_FOLDER_KIND_REQUIRED',
  /** Вложение чата больше лимита (100 МБ на файл; серверная сверка, #57). */
  CHAT_ATTACHMENT_TOO_LARGE: 'CHAT_ATTACHMENT_TOO_LARGE',
  /** Больше 20 загруженных-но-неотправленных вложений у пользователя (#57). */
  CHAT_ATTACHMENT_TOO_MANY: 'CHAT_ATTACHMENT_TOO_MANY',
  /** Файл стикера не прошёл проверку: формат (magic bytes) или лимит (#143). */
  CHAT_STICKER_INVALID: 'CHAT_STICKER_INVALID',
  /** Аватар не прошёл проверку: не изображение PNG/JPEG/WebP или больше
   *  лимита (квадратизация — серверная, sharp, #186). */
  FILE_AVATAR_INVALID: 'FILE_AVATAR_INVALID',
  /** Аватар отклонён по пиксельному потолку декодирования (4096², #231/#725):
   *  файл не битый и не тяжёлый по байтам — у фото слишком большое разрешение
   *  (кадр с телефона 6000×4000). Отдельный код — чтобы интерфейс показывал
   *  причину, а не «битое фото». */
  FILE_AVATAR_TOO_LARGE_RESOLUTION: 'FILE_AVATAR_TOO_LARGE_RESOLUTION',
  /** Суточный лимит «важных сообщений» отправителя исчерпан (#100). */
  CHAT_URGENT_LIMIT_EXCEEDED: 'CHAT_URGENT_LIMIT_EXCEEDED',
  /** «Важное сообщение» в беседе больше 20 участников запрещено (#100, I8). */
  CHAT_URGENT_GROUP_TOO_LARGE: 'CHAT_URGENT_GROUP_TOO_LARGE',
  /** Лимит участников беседы (200) достигнут — добавление отклонено (#186). */
  CHAT_MEMBERS_LIMIT_REACHED: 'CHAT_MEMBERS_LIMIT_REACHED',
  /** Нельзя поставить «Посмотреть позже» на непрочитанную беседу (#1960). */
  CHAT_SNOOZE_UNREAD: 'CHAT_SNOOZE_UNREAD',
  /** Отправка сообщения в личный чат с уволенным сотрудником запрещена (#1686). */
  CHAT_PEER_DEACTIVATED: 'CHAT_PEER_DEACTIVATED',
  /** Опрос закрыт — голосовать/менять голос нельзя (#1121). */
  CHAT_POLL_CLOSED: 'CHAT_POLL_CLOSED',
  /** Переголосование запрещено настройкой опроса (#1121). */
  CHAT_POLL_REVOTE_DISABLED: 'CHAT_POLL_REVOTE_DISABLED',
  /** Вариант не принадлежит опросу/дублируется/неверное число для режима. */
  CHAT_POLL_OPTION_INVALID: 'CHAT_POLL_OPTION_INVALID',
  /** Правка опроса после первого голоса запрещена (#1121). */
  CHAT_POLL_EDIT_LOCKED: 'CHAT_POLL_EDIT_LOCKED',
  /** В опросе уже максимум вариантов (12) — добавить нельзя (#1121). */
  CHAT_POLL_OPTIONS_LIMIT: 'CHAT_POLL_OPTIONS_LIMIT',
  /** Такой вариант в опросе уже есть (#1121). */
  CHAT_POLL_OPTION_DUPLICATE: 'CHAT_POLL_OPTION_DUPLICATE',
  /** Участник уже добавил максимум своих вариантов в опрос (#1121). */
  CHAT_POLL_USER_OPTIONS_LIMIT: 'CHAT_POLL_USER_OPTIONS_LIMIT',
  /** Опрос нельзя переслать копией — только ссылкой/в исходном чате (#1121). */
  CHAT_POLL_FORWARD_FORBIDDEN: 'CHAT_POLL_FORWARD_FORBIDDEN',
  /** Пересылка сообщений из закрытого проекта или конфиденциальной беседы за их пределы запрещена (#2006). */
  CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN: 'CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN',
  /** Добавление своих вариантов отключено настройкой или анонимностью (#1359). */
  CHAT_POLL_ADD_OPTION_DISABLED: 'CHAT_POLL_ADD_OPTION_DISABLED',
  /** Опросы не создаются в личных переписках 1:1 (#1793). */
  CHAT_POLL_DIRECT_FORBIDDEN: 'CHAT_POLL_DIRECT_FORBIDDEN',
  /** Фактический размер файла не совпал с заявленным (обрыв/подмена, #57). */
  FILE_SIZE_MISMATCH: 'FILE_SIZE_MISMATCH',
  /** Файл помещён в карантин (сканер пометил) и не отдаётся (ADR-0013). */
  FILE_QUARANTINED: 'FILE_QUARANTINED',
  /** Запрошенный байтовый диапазон вне файла (HTTP Range) — 416, #1005. */
  FILE_RANGE_NOT_SATISFIABLE: 'FILE_RANGE_NOT_SATISFIABLE',
  /** Движок офисного просмотра выключен (ONLYOFFICE не поднят, #138). */
  FILE_OFFICE_DISABLED: 'FILE_OFFICE_DISABLED',
  /** Формат не открывается в ONLYOFFICE (реестр office-formats, #138). */
  FILE_OFFICE_UNSUPPORTED: 'FILE_OFFICE_UNSUPPORTED',
  /** Файл больше потолка открытия в редакторе (#138; открывается скачиванием). */
  FILE_OFFICE_TOO_LARGE: 'FILE_OFFICE_TOO_LARGE',
  /** Вложение больше потолка чтения текста ИИ-агентом (#922). */
  FILE_TEXT_TOO_LARGE: 'FILE_TEXT_TOO_LARGE',
  /** Формат вложения не читается ассистентом: поддерживаются PDF и DOCX (#922). */
  FILE_TEXT_UNSUPPORTED: 'FILE_TEXT_UNSUPPORTED',
  /** Документ не удалось разобрать (битый/защищённый паролем, #922). */
  FILE_TEXT_INVALID: 'FILE_TEXT_INVALID',
  /** Извлечение текста не уложилось в потолок времени (#922). */
  FILE_TEXT_TIMEOUT: 'FILE_TEXT_TIMEOUT',
  /** Файл конфиденциального письма не читается ИИ ни при каком режиме
   *  (граница эпика #889, #922). */
  FILE_TEXT_FORBIDDEN: 'FILE_TEXT_FORBIDDEN',
  /** Контрагент с таким УНП уже есть в справочнике (в т.ч. в архиве);
   *  details — { counterpartyId, shortName, archived } (#460). */
  CRM_UNP_TAKEN: 'CRM_UNP_TAKEN',
  /** Контрагент в архиве: сначала верните его из архива (#460). */
  CRM_COUNTERPARTY_ARCHIVED: 'CRM_COUNTERPARTY_ARCHIVED',
  /** Удалить нельзя: на контрагента ссылаются письма или проекты —
   *  перенесите в архив, история должна сохраниться (#460). */
  CRM_COUNTERPARTY_IN_USE: 'CRM_COUNTERPARTY_IN_USE',
  /** Удалить нельзя: контакт — подписант писем; архивируйте контакт (#55). */
  CRM_CONTACT_IN_USE: 'CRM_CONTACT_IN_USE',
  /** Повторная регистрация: письмо уже зарегистрировано; details — { regNumber } (#55, Р3). */
  LETTER_ALREADY_REGISTERED: 'LETTER_ALREADY_REGISTERED',
  /** Ввод регистрации или правки не прошёл проверку (дата, подписант не из
   *  контактов корреспондента, уволенный адресат); details — { field, reason } (#55). */
  LETTER_REGISTRATION_INVALID: 'LETTER_REGISTRATION_INVALID',
  /** Удалить как спам можно только незарегистрированное письмо из «Новых» (#55, Р12). */
  LETTER_NOT_DELETABLE: 'LETTER_NOT_DELETABLE',
  /** Править регистрационные данные можно только у зарегистрированного письма (#55, Р11). */
  LETTER_NOT_EDITABLE: 'LETTER_NOT_EDITABLE',
  /** Подтверждение связи «ответ на» не прошло: цель не исходящее
   *  зарегистрированное письмо или не совпадает со свежей подсказкой;
   *  details — { field, reason } (#56, Р5). */
  LETTER_RELATION_INVALID: 'LETTER_RELATION_INVALID',
  /** Значение кастомного поля не прошло проверку (#431, ADR-0029):
   *  details.issues[] — { fieldId, reason: unknown|invalid|not_found|inactive|not_in_type, message }. */
  CUSTOM_FIELD_VALUE_INVALID: 'CUSTOM_FIELD_VALUE_INVALID',
  /** Не заполнены обязательные при приглашении атрибуты сотрудника (#815):
   *  details.fields[] — { fieldId, name }. */
  CUSTOM_FIELD_REQUIRED: 'CUSTOM_FIELD_REQUIRED',
  /** Имя занято атрибутом портала; details — { suggestion: {definitionId, name} } (#431, В3). */
  CUSTOM_FIELD_NAME_TAKEN: 'CUSTOM_FIELD_NAME_TAKEN',
  /** Смена типа несовместима с хранимыми значениями; details — { from, to } (#431, Р3). */
  CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE: 'CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE',
  /** Нельзя переключить атрибут из множественного в одиночный режим, пока есть записи
   *  с 2+ значениями; details — { count } (#1748). */
  CUSTOM_FIELD_MULTIPLE_IN_USE: 'CUSTOM_FIELD_MULTIPLE_IN_USE',
  /** Технический потолок 1000 атрибутов портала (страховка, #631 Р12);
   *  продуктового лимита нет — текст просит обратиться к разработчикам. */
  CUSTOM_FIELD_LIMIT_REACHED: 'CUSTOM_FIELD_LIMIT_REACHED',
  /** Формула не разбирается как AST или содержит неизвестную функцию (#632, Р2). */
  FORMULA_AST_INVALID: 'FORMULA_AST_INVALID',
  /** Результат формулы не совпадает с типом атрибута-ячейки (#632, Р2/Р13). */
  FORMULA_TYPE_MISMATCH: 'FORMULA_TYPE_MISMATCH',
  /** Источник формулы недоступен носителю (#632, матрица Р2/Р7);
   *  details — { source, hostKind }. */
  FORMULA_SOURCE_FORBIDDEN: 'FORMULA_SOURCE_FORBIDDEN',
  /** Превышен лимит языка: глубина/узлы/источники/литерал (#632, Р2). */
  FORMULA_LIMIT_EXCEEDED: 'FORMULA_LIMIT_EXCEEDED',
  /** В формульную ячейку нельзя вписать значение руками (#632, решение
   *  владельца по #660): значение пишет только формула — своя или типа/вида. */
  FORMULA_CELL_LOCKED: 'FORMULA_CELL_LOCKED',
  /** Поле закреплено окном создания или кнопкой (#496, Р4): ручная правка
   *  запрещена или нужна причина; details — `fieldLockedDetailsSchema`
   *  { keys, reason: locked|owners_only|reason_required }. HTTP 422. */
  FIELD_LOCKED: 'FIELD_LOCKED',
  /** У записи нет контейнера счёта (#630): задача не лежит в папке нужного
   *  вида, у проекта нет портфеля, поле пусто — номер не выдан, кнопка не
   *  проходит, счётчик не сдвигается. `details.reason` — причина. */
  NUMBER_CONTAINER_MISSING: 'NUMBER_CONTAINER_MISSING',
  /** Привязка несовместима с «внутри чего свой счёт» (#630): записи этого
   *  вида не лежат в таком контейнере (письма — не в папках, проект — не
   *  в проекте). `details.targets` — несовместимые привязки. */
  NUMBER_CONTAINER_UNREACHABLE: 'NUMBER_CONTAINER_UNREACHABLE',
  /** Номера уже выдавались — «внутри чего» и «начинать заново» не меняются
   *  (#630): иначе номера начнут повторяться; считать иначе — новый счётчик. */
  NUMBER_RULE_LOCKED: 'NUMBER_RULE_LOCKED',
  /** «Следующий номер» меньше уже выданного (#630): только вперёд. */
  NUMBER_NEXT_BACKWARDS: 'NUMBER_NEXT_BACKWARDS',
  /** У счётчика нет формул — ни у привязки, ни в ячейке (#630): номер
   *  выдаёт только кнопка процесса. */
  COUNTER_FORMULA_FORBIDDEN: 'COUNTER_FORMULA_FORBIDDEN',
  /** Счётчик руками не пишется (#630, Р10): номер выдаёт только движок. */
  NUMBER_CELL_IMMUTABLE: 'NUMBER_CELL_IMMUTABLE',
  /** В виде номера есть поле, пустое у этой записи (#630, вердикт 08.11):
   *  без подтверждения (`confirmEmptyNumberParts`) номер не выдан и не
   *  потрачен — окно «выдать так / вернуться». `details.segments` — какие. */
  NUMBER_SEGMENT_EMPTY: 'NUMBER_SEGMENT_EMPTY',
  /** В шаблон номера вставлено поле, у которого нет печатного значения
   *  (#630, AUD-010): ссылки на записи, деньги, даты, флаги и составные типы.
   *  Номер неизменяем после выдачи — внутренний id в нём недопустим, поэтому
   *  правило с такой вставкой не сохраняется. `details.segments` — какие
   *  вставки не поддержаны. HTTP 422. */
  NUMBER_SEGMENT_UNSUPPORTED: 'NUMBER_SEGMENT_UNSUPPORTED',
  /** «При создании» указан для не привязанного типа или невозможен этому
   *  виду записей (письмо со счётом по месту или полями письма) (#630). */
  NUMBER_TRIGGER_INVALID: 'NUMBER_TRIGGER_INVALID',
  /** Выдача существующим: записей без номера стало другое число, чем в
   *  предпросмотре (#630) — показать свежий предпросмотр. */
  NUMBER_BACKFILL_STALE: 'NUMBER_BACKFILL_STALE',
  /** Системный справочник защищён от удаления вариантов и переименования (#431, Р10). */
  DICTIONARY_SYSTEM_LOCKED: 'DICTIONARY_SYSTEM_LOCKED',
  /** Вариант с таким названием уже есть среди активных (#431). */
  DICTIONARY_ITEM_NAME_TAKEN: 'DICTIONARY_ITEM_NAME_TAKEN',
  /** Права системной роли «Администратор» неизменяемы (409); details — { roleId, code } (#379). */
  ROLE_LOCKED: 'ROLE_LOCKED',
  /** Выдать можно только право, которое есть у самого актора (403);
   *  details — { permissions } (#379, ADR-0034). */
  ROLE_PERMISSION_NOT_HELD: 'ROLE_PERMISSION_NOT_HELD',
  /** Нельзя убрать из роли «Администратор» последнего сотрудника — портал
   *  остался бы без администратора (409; #379, ADR-0034). */
  ROLE_LAST_ADMIN: 'ROLE_LAST_ADMIN',
  /** Узел структуры не подходит: не найден, чужой проект или не совпадает с
   *  проектом задачи (422, без оракула — не раскрывает существование; #467). */
  PROJECT_NODE_INVALID: 'PROJECT_NODE_INVALID',
  /** Перенос узла в собственного потомка (409; #467). */
  PROJECT_NODE_CYCLE: 'PROJECT_NODE_CYCLE',
  /** Удалить можно только пустой узел — в нём задачи или дочерние узлы (409;
   *  архивации узлов нет, вердикт 30.10; #467). */
  PROJECT_NODE_NOT_EMPTY: 'PROJECT_NODE_NOT_EMPTY',
  /** Шифр узла уже занят в этом проекте (409; #467). */
  PROJECT_NODE_CODE_TAKEN: 'PROJECT_NODE_CODE_TAKEN',
  /** Лимит структуры достигнут: узлов в проекте / детей у узла / глубина /
   *  размер пакета (409; #467). */
  PROJECT_NODE_LIMIT_REACHED: 'PROJECT_NODE_LIMIT_REACHED',
  /** Вид папки в архиве — создавать папки такого вида нельзя (409; #467). */
  PROJECT_NODE_KIND_ARCHIVED: 'PROJECT_NODE_KIND_ARCHIVED',
  /** Название вида папки уже занято (409; #467). */
  PROJECT_NODE_KIND_NAME_TAKEN: 'PROJECT_NODE_KIND_NAME_TAKEN',
  /** Вид папки не входит в допустимые виды типа проекта (422; #556). */
  PROJECT_NODE_KIND_NOT_ALLOWED: 'PROJECT_NODE_KIND_NOT_ALLOWED',
  /** Обязательные поля формы вида не заполнены: создание, смена вида или
   *  очистка (`details.reason`: create | kind_change | clear; 422; #556). */
  PROJECT_NODE_FIELDS_REQUIRED: 'PROJECT_NODE_FIELDS_REQUIRED',
  /** В задаче секретного проекта указаны сотрудники, которые не могут получать
   *  задачи: не участники проекта или только наблюдатели; details — { projectId, userIds }
   *  (422; #674). */
  PROJECT_TASK_MEMBERS_INVALID: 'PROJECT_TASK_MEMBERS_INVALID',
  /** Сотрудник назначен в задачах секретного проекта — снять/понизить его
   *  нельзя, пока он держит роли в задачах (422, `details.userId`; #714). */
  PROJECT_MEMBER_HAS_TASKS: 'PROJECT_MEMBER_HAS_TASKS',
  /** Сотрудник уже участвует в проекте из задач (открытый проект): вручную
   *  наблюдателя не выдают и снять такую строку нельзя (422,
   *  `details.userId`; #714). */
  PROJECT_MEMBER_ALREADY_PARTICIPANT: 'PROJECT_MEMBER_ALREADY_PARTICIPANT',
  /** Обязательные слоты формы типа проекта не заполнены/очищаются
   *  (`details.reason`: create | clear; 422; #631 Р10). */
  PROJECT_FIELDS_REQUIRED: 'PROJECT_FIELDS_REQUIRED',
  /** Форма вида ссылается на негодные атрибуты (`details.reason`:
   *  unknown_field | not_bindable; 422; #556, #631). */
  PROJECT_NODE_KIND_FORM_INVALID: 'PROJECT_NODE_KIND_FORM_INVALID',
  /** Форма типа проекта ссылается на негодные атрибуты (`details.reason`:
   *  unknown_field | not_bindable; 422; #631 Р10). */
  PROJECT_TYPE_FORM_INVALID: 'PROJECT_TYPE_FORM_INVALID',
  /** Проект в системном архиве: кнопки маршрута и изменения заблокированы (422; #856). */
  PROJECT_ARCHIVED: 'PROJECT_ARCHIVED',
  /** В системный архив можно перенести только завершённый проект (422; #856). */
  PROJECT_NOT_COMPLETED: 'PROJECT_NOT_COMPLETED',
  /** Проект уже находится в системном архиве (409; #856). */
  PROJECT_ALREADY_ARCHIVED: 'PROJECT_ALREADY_ARCHIVED',
  /** Проект не находится в системном архиве — возвращать нечего (409; #856). */
  PROJECT_NOT_ARCHIVED: 'PROJECT_NOT_ARCHIVED',
  /** Создание или перенос папки нарушает дерево папок типа проекта (422; #468). */
  PROJECT_TREE_PLACEMENT_FORBIDDEN: 'PROJECT_TREE_PLACEMENT_FORBIDDEN',
  /** Дерево папок типа проекта содержит ошибки (422; #468). */
  PROJECT_FOLDER_TREE_INVALID: 'PROJECT_FOLDER_TREE_INVALID',
  /** Схема проекта содержит ошибки валидации (422; #38). */
  PROJECT_SCHEME_INVALID: 'PROJECT_SCHEME_INVALID',
  /** Попытка изменить пройденный статус/карточку или удалить сработавший элемент схемы (409; #38). */
  PROJECT_SCHEME_PASSED_LOCKED: 'PROJECT_SCHEME_PASSED_LOCKED',
  /** Для сохранения изменений схемы идущего проекта обязательна причина (422; #38). */
  PROJECT_SCHEME_REASON_REQUIRED: 'PROJECT_SCHEME_REASON_REQUIRED',
  /** Элемент «Состав проекта» пуст — не выбрано ни одной папки для создания (422; #468). */
  PROJECT_COMPOSITION_EMPTY: 'PROJECT_COMPOSITION_EMPTY',
  /** ИИ-агент (#889): не настроен провайдер/модель — ассистент отвечать не
   *  может (409: запрос корректен, состояние портала не позволяет). */
  ASSISTANT_PROVIDER_NOT_CONFIGURED: 'ASSISTANT_PROVIDER_NOT_CONFIGURED',
  /** Провайдер из настроек не найден (удалён параллельно) — 404. */
  ASSISTANT_PROVIDER_NOT_FOUND: 'ASSISTANT_PROVIDER_NOT_FOUND',
  /** Прогон уже завершён/отменён — отменять нечего (409). */
  ASSISTANT_RUN_ALREADY_FINISHED: 'ASSISTANT_RUN_ALREADY_FINISHED',
  /** Провайдер не ответил/вернул ошибку на проверке соединения (502). */
  ASSISTANT_PROVIDER_UNAVAILABLE: 'ASSISTANT_PROVIDER_UNAVAILABLE',
  /** MCP-сервер из настроек не найден (удалён параллельно) — 404. */
  ASSISTANT_MCP_NOT_FOUND: 'ASSISTANT_MCP_NOT_FOUND',
  /** Голосовой ввод ассистента (#1300): запись больше лимита (413). */
  ASSISTANT_VOICE_TOO_LARGE: 'ASSISTANT_VOICE_TOO_LARGE',
  /** Голосовой ввод ассистента (#1300): MIME вне белого списка (415). */
  ASSISTANT_VOICE_UNSUPPORTED: 'ASSISTANT_VOICE_UNSUPPORTED',
  /** Голосовой ввод ассистента (#1300): фактическая длительность > 5 минут (422). */
  ASSISTANT_VOICE_TOO_LONG: 'ASSISTANT_VOICE_TOO_LONG',
  /** Голосовой ввод ассистента (#1300): контейнер не читается ffprobe (422). */
  ASSISTANT_VOICE_UNREADABLE: 'ASSISTANT_VOICE_UNREADABLE',
  /** Голосовой ввод ассистента (#1300): self-hosted STT выключен (503). */
  ASSISTANT_STT_UNAVAILABLE: 'ASSISTANT_STT_UNAVAILABLE',
  /** Голосовой ввод ассистента (#1300): STT не смог распознать запись (502). */
  ASSISTANT_STT_FAILED: 'ASSISTANT_STT_FAILED',
  /** Поиск по порталу (#952): запрос превысил `statement_timeout` (504;
   *  Postgres 57014 / Prisma P2028) — интерфейс предлагает уточнить запрос. */
  SEARCH_TIMEOUT: 'SEARCH_TIMEOUT',
  /** Списки с расширением (#435): поле фильтра/сортировки/группировки/итогов
   *  неизвестно (атрибут удалён или опечатка), системное поле чужой сущности
   *  или оператор несовместим со значением (`details {field, reason}`; 422). */
  LIST_FIELD_INVALID: 'LIST_FIELD_INVALID',
  /** Выгрузка списка (#435): колонка вида ссылается на недоступное поле —
   *  сервер не может собрать CSV (`details {field}`; 422). */
  LIST_EXPORT_COLUMN_INVALID: 'LIST_EXPORT_COLUMN_INVALID',
  /** Отсутствия (#1097): эту причину сотрудник не может поставить себе сам
   *  (403; `details.type`). */
  ABSENCE_TYPE_NOT_ALLOWED: 'ABSENCE_TYPE_NOT_ALLOWED',
  /** Сотрудник или заместитель не подходит (`details { field: 'userId' |
   *  'substituteId', reason: 'not_found' | 'inactive' | 'same_as_user' }`; 422). */
  ABSENCE_EMPLOYEE_INVALID: 'ABSENCE_EMPLOYEE_INVALID',
  /** Итоговый период отсутствия не проходит правила причины
   *  (`details.reason` — `AbsencePeriodIssue`; 422). */
  ABSENCE_PERIOD_INVALID: 'ABSENCE_PERIOD_INVALID',
  /** У сотрудника уже есть отсутствие без даты окончания (409;
   *  `details.absenceId`): сначала закройте его. */
  ABSENCE_OPEN_ENDED_CONFLICT: 'ABSENCE_OPEN_ENDED_CONFLICT',
  /** Заявка на отсутствие уже рассмотрена или находится в другом статусе (409;
   *  `details.currentStatus`, #1485). */
  ABSENCE_STATUS_CONFLICT: 'ABSENCE_STATUS_CONFLICT',
  /** Нет права на оформление отсутствия в статусе «Оформлено» без согласования (403, #1485). */
  ABSENCE_APPROVAL_REQUIRED: 'ABSENCE_APPROVAL_REQUIRED',
  /** PDF-копия документа исходящего ещё не готова или конвертер отказал (422, #464). */
  LETTER_PDF_NOT_READY: 'LETTER_PDF_NOT_READY',
  /** Бумажная подпись: для отправки по почте нужен скан подписанного письма (422, #464). */
  LETTER_SIGNED_SCAN_REQUIRED: 'LETTER_SIGNED_SCAN_REQUIRED',
  /** Отправка по почте не настроена или выключена флагом (409, #464). */
  LETTER_MAIL_NOT_CONFIGURED: 'LETTER_MAIL_NOT_CONFIGURED',
  /** Список подписантов исходящих пуст (422, #464). */
  LETTER_SIGNERS_NOT_CONFIGURED: 'LETTER_SIGNERS_NOT_CONFIGURED',
  /** У исходящего не приложен основной документ (422, #464). */
  LETTER_DOCUMENT_REQUIRED: 'LETTER_DOCUMENT_REQUIRED',
  /** Раскладку Главной успел сохранить другой редактор (409;
   *  `details.currentRevision`): нужно обновить документ (#1201). */
  HOME_DASHBOARD_REVISION_CONFLICT: 'HOME_DASHBOARD_REVISION_CONFLICT',
  /** У проекта уже создана собственная база знаний (409; `details.spaceId`, #1208). */
  KB_PROJECT_SPACE_EXISTS: 'KB_PROJECT_SPACE_EXISTS',
  /** База знаний в архиве — редактирование запрещено (409; #1208). */
  KB_SPACE_ARCHIVED: 'KB_SPACE_ARCHIVED',
  /** Проектная база знаний заморожена, так как проект в архиве (409; #1208). */
  KB_SPACE_READ_ONLY: 'KB_SPACE_READ_ONLY',
  /** Попытка перенести узел дерева в самого себя или своего потомка (409; #1208). */
  KB_PAGE_CYCLE: 'KB_PAGE_CYCLE',
  /** Превышена максимальная глубина вложенности дерева (12 уровней; 409; #1208). */
  KB_DEPTH_LIMIT: 'KB_DEPTH_LIMIT',
  /** Достигнут потолок узлов в одной базе знаний (2000; 409; #1208). */
  KB_SPACE_LIMIT: 'KB_SPACE_LIMIT',
  /** Нельзя удалить непустую папку/страницу с дочерними узлами (409; #1208). */
  KB_PAGE_NOT_EMPTY: 'KB_PAGE_NOT_EMPTY',
  /** Конфликт одновременного редактирования статьи (`expectedVersion` устарела; 409; #1208). */
  KB_VERSION_CONFLICT: 'KB_VERSION_CONFLICT',
  /** Родительский узел не существует, в архиве или из другой базы (422; #1208). */
  KB_PARENT_INVALID: 'KB_PARENT_INVALID',
  /** Папку нельзя перевести в статус черновика (422; #1208). */
  KB_FOLDER_STATUS_INVALID: 'KB_FOLDER_STATUS_INVALID',
  /** Субъект правила доступа (роль, отдел или сотрудник) не найден или неактивен (422; #1208). */
  KB_ACCESS_SUBJECT_INVALID: 'KB_ACCESS_SUBJECT_INVALID',
  /** Файл/изображение статьи превышает лимит 25 МБ (413; #1208). */
  KB_FILE_TOO_LARGE: 'KB_FILE_TOO_LARGE',
  /** Достигнут предел вложений статьи (100 файлов; 409; #1208). */
  KB_FILE_LIMIT: 'KB_FILE_LIMIT',
  /** Реестр не найден или недоступен пользователю (404; #636). */
  REGISTRY_NOT_FOUND: 'REGISTRY_NOT_FOUND',
  /** Название реестра уже занято (409; #636). */
  REGISTRY_NAME_TAKEN: 'REGISTRY_NAME_TAKEN',
  /** Реестр в архиве — добавление, правка и удаление строк запрещены (409; #636). */
  REGISTRY_ARCHIVED: 'REGISTRY_ARCHIVED',
  /** Обязательные поля формы строки реестра не заполнены (422; #636). */
  REGISTRY_FIELDS_REQUIRED: 'REGISTRY_FIELDS_REQUIRED',
  /** Рамка контекста строки недоступна пользователю или некорректна (404/422; #636/#637). */
  REGISTRY_SCOPE_FORBIDDEN: 'REGISTRY_SCOPE_FORBIDDEN',
  /** Реестр работает в режиме «только добавление»: удаление строк запрещено (409; #557). */
  REGISTRY_APPEND_ONLY: 'REGISTRY_APPEND_ONLY',
  /** Нельзя добавить подзадачу или открепить её от закрытой родительской задачи (409; #557, #1965). */
  TASK_PARENT_CLOSED: 'TASK_PARENT_CLOSED',
  /** Нельзя изменить или снять родителя у закрытой задачи (409; #1965). */
  TASK_CLOSED_REPARENT: 'TASK_CLOSED_REPARENT',
  /** Нельзя сменить тип закрытой задачи (409; #557). */
  TASK_CLOSED_TYPE_CHANGE: 'TASK_CLOSED_TYPE_CHANGE',
  /** Поле закрыто от редактирования на текущем статусе маршрута (422; #557). */
  STAGE_FIELD_READ_ONLY: 'STAGE_FIELD_READ_ONLY',
  /** Отчёт не найден или недоступен пользователю (404 без оракула; #1466). */
  REPORT_NOT_FOUND: 'REPORT_NOT_FOUND',
  /** Папка отчётов не найдена (404; #1466). */
  REPORT_FOLDER_NOT_FOUND: 'REPORT_FOLDER_NOT_FOUND',
  /** Папка отчётов с таким названием уже существует на этом уровне (409; #1466). */
  REPORT_FOLDER_NAME_TAKEN: 'REPORT_FOLDER_NAME_TAKEN',
  /** Попытка перенести папку отчётов в саму себя или своего потомка (422; #1466). */
  REPORT_FOLDER_CYCLE: 'REPORT_FOLDER_CYCLE',
  /** Превышена максимальная глубина вложенности папок отчётов (5 уровней; 422; #1466). */
  REPORT_FOLDER_DEPTH_LIMIT: 'REPORT_FOLDER_DEPTH_LIMIT',
  /** Недостаточно прав для действия с отчётом или папкой (403; #1466). */
  REPORT_FORBIDDEN: 'REPORT_FORBIDDEN',
  /** Конфликт одновременного редактирования отчёта (409; #1466). */
  REPORT_REVISION_CONFLICT: 'REPORT_REVISION_CONFLICT',
  /** Недопустимое поле или сущность в конструкторе BI-запроса (422; #1466). */
  REPORT_QUERY_FIELD_INVALID: 'REPORT_QUERY_FIELD_INVALID',
  /** Превышено время расчёта BI-запроса (504; #1466). */
  REPORT_QUERY_TIMEOUT: 'REPORT_QUERY_TIMEOUT',
  /** Неподдерживаемый тип изображения для медиа-виджета (422; #1466). */
  REPORT_MEDIA_INVALID_TYPE: 'REPORT_MEDIA_INVALID_TYPE',
  /** Изображение медиа-виджета превышает лимит 15 МБ (413; #1466). */
  REPORT_MEDIA_TOO_LARGE: 'REPORT_MEDIA_TOO_LARGE',
  /** Достигнут предел изображений в одном дашборде/отчёте (100; 409; #1466). */
  REPORT_MEDIA_LIMIT: 'REPORT_MEDIA_LIMIT',
  /** Файл официального зарегистрированного письма защищён от удаления из «Хранилища» (409; #1238). */
  STORAGE_FILE_PROTECTED: 'STORAGE_FILE_PROTECTED',
  /** Пересборка индекса или сверка хранилища уже выполняется (409; #1238). */
  STORAGE_REINDEX_IN_PROGRESS: 'STORAGE_REINDEX_IN_PROGRESS',
  /** Повторное уведомление тому же сотруднику об объёме файлов чаще раза в сутки (429; #1238). */
  STORAGE_NOTIFY_RATE_LIMITED: 'STORAGE_NOTIFY_RATE_LIMITED',
  /** Тип ресурса с таким названием уже существует (409; #470). */
  RESOURCE_TYPE_NAME_TAKEN: 'RESOURCE_TYPE_NAME_TAKEN',
  /** Тип ресурса используется (есть живые ресурсы, пулы или бессрочные брони; 409; #470). */
  RESOURCE_TYPE_IN_USE: 'RESOURCE_TYPE_IN_USE',
  /** Ресурс недоступен для бронирования (на обслуживании или в архиве; 409; #470). */
  RESOURCE_UNAVAILABLE: 'RESOURCE_UNAVAILABLE',
  /** Нельзя уменьшить количество единиц: в активных бронях занято больше слотов (409; #470). */
  RESOURCE_CAPACITY_IN_USE: 'RESOURCE_CAPACITY_IN_USE',
  /** У ресурса есть активные или будущие бронирования — подтвердите их отмену (409; #470). */
  RESOURCE_HAS_ACTIVE_BOOKINGS: 'RESOURCE_HAS_ACTIVE_BOOKINGS',
  /** Выбранное время ресурса (или связанного водителя) уже занято (409; #470). */
  RESOURCE_BOOKING_CONFLICT: 'RESOURCE_BOOKING_CONFLICT',
  /** Недопустимый переход статуса брони (например, возврат будущей или отменённой; 409; #470). */
  RESOURCE_BOOKING_INVALID_STATE: 'RESOURCE_BOOKING_INVALID_STATE',
  /** Связанная дочерняя бронь (водителя) управляется только через основную бронь (409; #470). */
  RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT: 'RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT',
  /** Для этого типа ресурсов запрещена бессрочная выдача «До возврата» (422; #470). */
  RESOURCE_OPEN_ENDED_NOT_ALLOWED: 'RESOURCE_OPEN_ENDED_NOT_ALLOWED',
  /** Для этого типа ресурсов запрещено указывать количество больше 1 (422; #470). */
  RESOURCE_QUANTITY_NOT_ALLOWED: 'RESOURCE_QUANTITY_NOT_ALLOWED',
  CALENDAR_EVENT_NOT_FOUND: 'CALENDAR_EVENT_NOT_FOUND',
  CALENDAR_EVENT_CANCELLED: 'CALENDAR_EVENT_CANCELLED',
  CALENDAR_COMPANY_EVENT_FORBIDDEN: 'CALENDAR_COMPANY_EVENT_FORBIDDEN',
  /** Системная почта на сервере не настроена (503; #991, #1486). */
  MAIL_NOT_CONFIGURED: 'MAIL_NOT_CONFIGURED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Маска доменного кода: `MODULE_REASON` (SCREAMING_SNAKE с одним подчёркиванием-разделителем). */
export const DOMAIN_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;
