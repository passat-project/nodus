import { ErrorCode } from '../errors/error-codes.js';

/**
 * Русские UI-строки для системных кодов ошибок (I15: `message` в ответе —
 * английский технический, пользователю показываем строку по `code`).
 * Доменные коды модулей добавляются сюда же по мере появления модулей.
 */
export const errorMessages: Record<ErrorCode, string> = {
  [ErrorCode.VALIDATION_FAILED]: 'Проверьте правильность заполнения полей',
  [ErrorCode.UNAUTHENTICATED]: 'Требуется вход в систему',
  [ErrorCode.FORBIDDEN]: 'Недостаточно прав для этого действия',
  [ErrorCode.NOT_FOUND]: 'Объект не найден или у вас нет к нему доступа',
  [ErrorCode.CONFLICT]: 'Действие конфликтует с текущим состоянием объекта',
  [ErrorCode.RATE_LIMITED]: 'Слишком много запросов, повторите чуть позже',
  [ErrorCode.INTERNAL_ERROR]: 'Внутренняя ошибка, мы уже разбираемся',
  [ErrorCode.PAYLOAD_TOO_LARGE]: 'Файл или данные запроса слишком большие',
  [ErrorCode.UNSUPPORTED_MEDIA_TYPE]: 'Формат данных запроса не поддерживается',
  [ErrorCode.AUTH_INVALID_CREDENTIALS]: 'Неверный email или пароль',
  [ErrorCode.AUTH_SESSION_INVALID]: 'Сессия завершена, войдите снова',
  [ErrorCode.AUTH_ACCOUNT_NOT_ACTIVATED]:
    'Учётная запись ещё не активирована — откройте ссылку-приглашение',
  [ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN]: 'У вашей учётной записи нет прав администратора',
  [ErrorCode.AUTH_ADMIN_MODE_NETWORK_DENIED]:
    'Режим администратора доступен только из сети компании или через корпоративный VPN',
  [ErrorCode.AUTH_ADMIN_MODE_EXPIRED]: 'Режим администратора завершён',
  [ErrorCode.ROLE_PERMISSION_SERVER_MANAGED]:
    'Это право назначается только администратором сервера в конфигурации развёртывания',
  [ErrorCode.INVITATION_INVALID]: 'Ссылка недействительна или устарела — запросите новую',
  [ErrorCode.INVITATION_EMAIL_MISMATCH]: 'Почта не совпадает с приглашением',
  [ErrorCode.INVITATION_ALREADY_USED]: 'Эта ссылка уже использована',
  [ErrorCode.PASSWORD_RESET_INVALID]: 'Ссылка для сброса пароля недействительна',
  [ErrorCode.DIRECTORY_EMAIL_TAKEN]: 'Пользователь с таким email уже существует',
  [ErrorCode.DIRECTORY_SELF_RESET]: 'Себе сбросить пароль нельзя',
  [ErrorCode.DIRECTORY_EMAIL_UNCHANGED]: 'Новый адрес совпадает с текущим логином сотрудника',
  [ErrorCode.DIRECTORY_REFERENCE_INVALID]:
    'Выбранный объект не существует, неактивен или не подходит по виду структуры',
  [ErrorCode.DIRECTORY_POSITION_IN_USE]:
    'Должность используется: сначала переведите сотрудников на другую должность',
  [ErrorCode.DIRECTORY_POSITION_EXISTS]: 'Должность с таким названием уже есть',
  [ErrorCode.DIRECTORY_SELF_DEACTIVATE]: 'Себя уволить нельзя',
  [ErrorCode.DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN]:
    'Подразделение нельзя открепить от структуры — выберите вышестоящее подразделение',
  [ErrorCode.DIRECTORY_DEPARTMENT_LEGAL_FORBIDDEN]:
    'Юридическое подразделение удалить нельзя — удаляются только управленческие',
  [ErrorCode.TASK_LAST_STAGE]: 'Единственную стадию удалить нельзя',
  [ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED]: 'Такой переход сейчас недоступен',
  [ErrorCode.WORKFLOW_TRANSITION_BLOCKED]: 'Переход заблокирован: не выполнены условия',
  [ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID]: 'Заполните окно перехода',
  [ErrorCode.WORKFLOW_OVERRIDE_REASON_REQUIRED]: 'Чтобы обойти условие, укажите причину',
  [ErrorCode.WORKFLOW_GATE_OVERRIDE_FORBIDDEN]: 'Обход этой проверки запрещён настройкой процесса',
  [ErrorCode.WORKFLOW_NUMBERING_NOT_CONFIGURED]:
    'У типа не настроена нумерация — номер присвоить нельзя, обратитесь к администратору',
  [ErrorCode.TASK_PARENT_CYCLE]: 'Задачу нельзя сделать подзадачей её же подзадачи',
  [ErrorCode.TASK_TIMER_NOT_RUNNING]: 'Таймер не запущен',
  [ErrorCode.TASK_TIMER_STAGE_NOT_ACTIVE]:
    'Переведите задачу в статус «В работе», чтобы запустить таймер',
  [ErrorCode.TASK_TIME_DATE_IN_FUTURE]: 'Дата трудозатрат не может быть в будущем',
  [ErrorCode.WORKFLOW_VERSION_CONFLICT]: 'Маршрут уже изменили — загрузите свежую версию',
  [ErrorCode.WORKFLOW_INVALID]: 'Схема маршрута содержит проблемы — исправьте их',
  [ErrorCode.WORKFLOW_STEP_FAILED]: 'Шаг кнопки не выполнился — нажатие отменено',
  [ErrorCode.WORKFLOW_MIGRATION_REQUIRED]:
    'Удаляемые статусы содержат задачи — выберите, куда их перенести',
  [ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED]: 'Системный тип так изменить нельзя',
  [ErrorCode.PROCESS_TYPE_FORBIDDEN]: 'Этот тип процесса вам недоступен',
  [ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED]: 'Заполните обязательные поля задачи',
  [ErrorCode.PROCESS_TYPE_DATE_IN_PAST]: 'Дата не может быть раньше сегодняшнего дня',
  [ErrorCode.PROCESS_TYPE_PRESET_INVALID]:
    'Настройка типа ссылается на недоступное значение — обратитесь к администратору',
  [ErrorCode.CUSTOM_FIELD_BINDING_INVALID]: 'Место привязки недоступно — проверьте список мест',
  [ErrorCode.PROCESS_TYPE_NAME_TAKEN]: 'Тип с таким названием уже существует',
  [ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT]: 'Этот тип нельзя создать в проекте такого типа',
  [ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED]: 'Этот тип создаётся только в проекте',
  [ErrorCode.PROCESS_TYPE_FOLDER_KIND_REQUIRED]: 'Этот тип создаётся только в папке своего типа',
  [ErrorCode.CHAT_ATTACHMENT_TOO_LARGE]:
    'Файл больше 100 МБ — вложения такого размера не поддерживаются',
  [ErrorCode.TASK_ATTACHMENT_TOO_LARGE]: 'Файл больше 200 МБ — выберите файл меньшего размера',
  [ErrorCode.TASK_ATTACHMENT_LIMIT]: 'В задаче уже 20 файлов — больше прикрепить нельзя',
  [ErrorCode.TASK_CLOSED_ATTACHMENTS]: 'Задача закрыта — файлы доступны только для просмотра',
  [ErrorCode.CHAT_ATTACHMENT_TOO_MANY]:
    'Слишком много неотправленных вложений — сначала отправьте или уберите лишние',
  [ErrorCode.CHAT_STICKER_INVALID]:
    'Стикер не подошёл: нужны WebP/PNG до 512 КБ или WebM без звука до 256 КБ',
  [ErrorCode.CHAT_URGENT_LIMIT_EXCEEDED]:
    'Дневной лимит важных сообщений исчерпан — попробуйте завтра или напишите обычным сообщением',
  [ErrorCode.CHAT_URGENT_GROUP_TOO_LARGE]:
    'Важные сообщения не отправляют в беседы больше 20 участников',
  [ErrorCode.CHAT_MEMBERS_LIMIT_REACHED]: 'В беседе уже максимум участников (200)',
  [ErrorCode.CHAT_SNOOZE_UNREAD]: 'Отложить можно только прочитанную беседу',
  [ErrorCode.CHAT_PEER_DEACTIVATED]: 'Сотрудник уволен — отправка сообщений недоступна',
  [ErrorCode.CHAT_POLL_CLOSED]: 'Опрос уже завершён — голосовать нельзя',
  [ErrorCode.CHAT_POLL_REVOTE_DISABLED]: 'В этом опросе нельзя менять голос',
  [ErrorCode.CHAT_POLL_OPTION_INVALID]: 'Выбран недопустимый вариант ответа',
  [ErrorCode.CHAT_POLL_EDIT_LOCKED]: 'Опрос уже начали — изменить его нельзя',
  [ErrorCode.CHAT_POLL_OPTIONS_LIMIT]: 'В опросе уже 12 вариантов — больше нельзя',
  [ErrorCode.CHAT_POLL_OPTION_DUPLICATE]: 'Такой вариант в опросе уже есть',
  [ErrorCode.CHAT_POLL_USER_OPTIONS_LIMIT]: 'Вы уже добавили 3 варианта в этот опрос',
  [ErrorCode.CHAT_POLL_FORWARD_FORBIDDEN]: 'Опрос нельзя переслать',
  [ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN]:
    'Нельзя пересылать сообщения из закрытого проекта или конфиденциальной беседы за их пределы',
  [ErrorCode.CHAT_POLL_ADD_OPTION_DISABLED]: 'В этом опросе нельзя добавлять свои варианты',
  [ErrorCode.CHAT_POLL_DIRECT_FORBIDDEN]: 'В личной переписке опросы недоступны',
  [ErrorCode.FILE_SIZE_MISMATCH]: 'Файл передался не полностью — попробуйте ещё раз',
  [ErrorCode.FILE_QUARANTINED]: 'Файл заблокирован проверкой безопасности',
  [ErrorCode.FILE_RANGE_NOT_SATISFIABLE]:
    'Запрошенный фрагмент файла недоступен — обновите страницу',
  [ErrorCode.FILE_OFFICE_DISABLED]: 'Просмотр документов недоступен — скачайте файл',
  [ErrorCode.FILE_OFFICE_UNSUPPORTED]: 'Этот формат не открывается в браузере — скачайте файл',
  [ErrorCode.FILE_OFFICE_TOO_LARGE]: 'Файл слишком большой для просмотра — скачайте его',
  [ErrorCode.FILE_TEXT_TOO_LARGE]:
    'Вложение слишком большое для чтения ассистентом — скачайте и откройте его',
  [ErrorCode.FILE_TEXT_UNSUPPORTED]:
    'Ассистент читает PDF и DOCX; этот формат — скачайте и откройте вручную',
  [ErrorCode.FILE_TEXT_INVALID]:
    'Не удалось прочитать документ: возможно, он повреждён или защищён паролем',
  [ErrorCode.FILE_TEXT_TIMEOUT]: 'Документ слишком долго читается — попробуйте позже',
  [ErrorCode.FILE_TEXT_FORBIDDEN]:
    'Вложение конфиденциального письма не читается ассистентом — откройте его вручную',
  [ErrorCode.FILE_AVATAR_INVALID]: 'Фото не подошло: нужно PNG, JPEG или WebP до 10 МБ',
  [ErrorCode.FILE_AVATAR_TOO_LARGE_RESOLUTION]:
    'Слишком большое разрешение фото — выберите другое или уменьшите его',
  [ErrorCode.CRM_UNP_TAKEN]: 'Контрагент с таким УНП уже есть в справочнике',
  [ErrorCode.CRM_COUNTERPARTY_ARCHIVED]: 'Контрагент в архиве — сначала верните его',
  [ErrorCode.CRM_COUNTERPARTY_IN_USE]:
    'У контрагента есть письма или проекты — удалить нельзя, перенесите в архив',
  [ErrorCode.CRM_CONTACT_IN_USE]: 'Контакт подписывал письма — удалить нельзя, перенесите в архив',
  [ErrorCode.LETTER_ALREADY_REGISTERED]: 'Письмо уже зарегистрировано',
  [ErrorCode.LETTER_REGISTRATION_INVALID]: 'Проверьте отмеченные поля регистрации',
  [ErrorCode.LETTER_NOT_DELETABLE]: 'Удалить можно только незарегистрированное письмо из «Новых»',
  [ErrorCode.LETTER_NOT_EDITABLE]: 'Править данные можно только у зарегистрированного письма',
  [ErrorCode.LETTER_RELATION_INVALID]: 'Связь «ответ на» не подходит — проверьте подсказку',
  [ErrorCode.CUSTOM_FIELD_VALUE_INVALID]: 'Значение атрибута не подходит — проверьте отмеченные',
  [ErrorCode.CUSTOM_FIELD_REQUIRED]: 'Заполните обязательные кастомные атрибуты',
  [ErrorCode.CUSTOM_FIELD_NAME_TAKEN]: 'Атрибут с таким названием уже есть',
  [ErrorCode.CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE]:
    'Тип нельзя сузить без потери данных — создайте новый атрибут',
  [ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE]:
    'Нельзя выключить «Несколько значений»: в записях уже выбрано больше одного значения',
  [ErrorCode.CUSTOM_FIELD_LIMIT_REACHED]:
    'Достигнут технический предел числа атрибутов — обратитесь к разработчикам',
  [ErrorCode.FORMULA_AST_INVALID]: 'Формула не распознана — проверьте её в редакторе',
  [ErrorCode.FORMULA_TYPE_MISMATCH]:
    'Результат формулы не подходит к типу атрибута — измените формулу',
  [ErrorCode.FORMULA_SOURCE_FORBIDDEN]: 'В этой формуле нельзя использовать выбранный источник',
  [ErrorCode.FORMULA_LIMIT_EXCEEDED]: 'Формула слишком большая — упростите её',
  [ErrorCode.FORMULA_CELL_LOCKED]: 'Ячейку считает формула — вписать значение нельзя',
  [ErrorCode.FIELD_LOCKED]: 'Поле закреплено — изменить его вручную нельзя',
  [ErrorCode.NUMBER_CONTAINER_MISSING]:
    'Номер не выдан: запись не лежит там, где ведётся счёт (папка, проект или портфель)',
  [ErrorCode.NUMBER_CONTAINER_UNREACHABLE]:
    'Такие записи не лежат там, где ведётся счёт, — измените «Вести счёт отдельно для» или уберите тип',
  [ErrorCode.NUMBER_RULE_LOCKED]:
    'Номера уже выдавались — «Вести счёт отдельно для» и «Начинать заново» не меняются. Создайте новый счётчик',
  [ErrorCode.NUMBER_NEXT_BACKWARDS]:
    'Следующий номер не может быть меньше уже выданного — номера не повторяются',
  [ErrorCode.COUNTER_FORMULA_FORBIDDEN]: 'У счётчика нет формулы — номер выдаёт процесс',
  [ErrorCode.NUMBER_CELL_IMMUTABLE]: 'Номер счётчика выдаёт процесс — вписать вручную нельзя',
  [ErrorCode.NUMBER_SEGMENT_EMPTY]:
    'В номере есть незаполненное поле — подтвердите выдачу или сначала заполните поле',
  [ErrorCode.NUMBER_SEGMENT_UNSUPPORTED]:
    'Это поле нельзя вставить в номер — у него нет печатного значения. Уберите вставку',
  [ErrorCode.NUMBER_TRIGGER_INVALID]:
    'Этому типу нельзя выдавать номер при создании — выберите кнопку процесса',
  [ErrorCode.NUMBER_BACKFILL_STALE]:
    'Пока окно было открыто, записей без номера стало другое число — проверьте ещё раз',
  [ErrorCode.DICTIONARY_SYSTEM_LOCKED]: 'Системный справочник изменить нельзя',
  [ErrorCode.DICTIONARY_ITEM_NAME_TAKEN]: 'Такой вариант уже есть в списке',
  [ErrorCode.ROLE_LOCKED]: 'Права администратора не меняются — у него всегда все права',
  [ErrorCode.ROLE_PERMISSION_NOT_HELD]: 'Выдать можно только право, которое есть у вас',
  [ErrorCode.ROLE_LAST_ADMIN]: 'Нельзя убрать последнего администратора портала',
  [ErrorCode.PROJECT_NODE_INVALID]: 'Узел недоступен — проверьте структуру проекта',
  [ErrorCode.PROJECT_NODE_CYCLE]: 'Узел нельзя перенести внутрь самого себя',
  [ErrorCode.PROJECT_NODE_NOT_EMPTY]:
    'Узел не пустой — сначала перенесите из него задачи, дочерние узлы и очистите чат папки',
  [ErrorCode.PROJECT_NODE_CODE_TAKEN]: 'Шифр уже занят другим узлом этого проекта',
  [ErrorCode.PROJECT_NODE_LIMIT_REACHED]: 'Достигнут предел структуры проекта',
  [ErrorCode.PROJECT_NODE_KIND_ARCHIVED]: 'Этот тип папки в архиве — выберите другой',
  [ErrorCode.PROJECT_NODE_KIND_NAME_TAKEN]: 'Тип папки с таким названием уже есть',
  [ErrorCode.PROJECT_NODE_FIELDS_REQUIRED]: 'Заполните обязательные поля папки',
  [ErrorCode.PROJECT_TASK_MEMBERS_INVALID]: 'У сотрудников нет доступа к закрытому проекту',
  [ErrorCode.PROJECT_MEMBER_HAS_TASKS]:
    'Сотрудник назначен в задачах проекта — сначала снимите его с задач',
  [ErrorCode.PROJECT_MEMBER_ALREADY_PARTICIPANT]: 'Сотрудник уже участвует в проекте из задач',
  [ErrorCode.PROJECT_FIELDS_REQUIRED]: 'Заполните обязательные атрибуты проекта',
  [ErrorCode.PROJECT_NODE_KIND_FORM_INVALID]: 'Форма типа папки ссылается на негодные атрибуты',
  [ErrorCode.PROJECT_TYPE_FORM_INVALID]: 'Форма типа проекта ссылается на негодные атрибуты',
  [ErrorCode.PROJECT_ARCHIVED]: 'Проект в архиве — сначала верните его из архива',
  [ErrorCode.PROJECT_NOT_COMPLETED]: 'В архив можно убрать только завершённый проект',
  [ErrorCode.PROJECT_ALREADY_ARCHIVED]: 'Проект уже находится в архиве',
  [ErrorCode.PROJECT_NOT_ARCHIVED]: 'Проект не находится в архиве',
  [ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN]:
    'В этом месте нельзя создать или перенести папку такого типа по дереву проекта',
  [ErrorCode.PROJECT_FOLDER_TREE_INVALID]: 'Дерево папок типа проекта содержит ошибки',
  [ErrorCode.PROJECT_SCHEME_INVALID]:
    'Схема проекта содержит ошибки — исправьте их перед сохранением',
  [ErrorCode.PROJECT_SCHEME_PASSED_LOCKED]:
    'Пройденные статусы и сработавшие элементы схемы проекта нельзя изменять или удалять',
  [ErrorCode.PROJECT_SCHEME_REASON_REQUIRED]: 'Укажите причину изменения схемы идущего проекта',
  [ErrorCode.PROJECT_COMPOSITION_EMPTY]: 'Выберите хотя бы одну папку в составе проекта',
  [ErrorCode.PROJECT_NODE_KIND_NOT_ALLOWED]: 'Этот тип папки не назначен типу проекта',
  [ErrorCode.ASSISTANT_PROVIDER_NOT_CONFIGURED]:
    'ИИ-агент не настроен: добавьте провайдера и модель в настройках',
  [ErrorCode.ASSISTANT_PROVIDER_NOT_FOUND]: 'Провайдер не найден',
  [ErrorCode.ASSISTANT_RUN_ALREADY_FINISHED]: 'Ответ уже завершён',
  [ErrorCode.ASSISTANT_PROVIDER_UNAVAILABLE]: 'Провайдер моделей не отвечает',
  [ErrorCode.ASSISTANT_MCP_NOT_FOUND]: 'MCP-сервер не найден',
  [ErrorCode.ASSISTANT_VOICE_TOO_LARGE]: 'Запись слишком большая — сократите её и повторите',
  [ErrorCode.ASSISTANT_VOICE_TOO_LONG]: 'Запись длиннее 5 минут — сократите её и повторите',
  [ErrorCode.ASSISTANT_VOICE_UNREADABLE]: 'Не удалось прочитать запись — попробуйте ещё раз',
  [ErrorCode.ASSISTANT_VOICE_UNSUPPORTED]: 'Этот формат аудио не поддерживается',
  [ErrorCode.ASSISTANT_STT_UNAVAILABLE]: 'Распознавание речи сейчас недоступно — попробуйте позже',
  [ErrorCode.ASSISTANT_STT_FAILED]: 'Не удалось распознать речь — попробуйте ещё раз',
  [ErrorCode.SEARCH_TIMEOUT]: 'Запрос слишком тяжёлый — уточните его и повторите',
  [ErrorCode.LIST_FIELD_INVALID]: 'Поле списка неизвестно или не подходит этой выборке',
  [ErrorCode.LIST_EXPORT_COLUMN_INVALID]: 'Колонку выгрузки собрать не удалось',
  [ErrorCode.ABSENCE_TYPE_NOT_ALLOWED]: 'Эту причину отсутствия может указать только отдел кадров',
  [ErrorCode.ABSENCE_EMPLOYEE_INVALID]: 'Выберите действующего сотрудника',
  [ErrorCode.ABSENCE_PERIOD_INVALID]: 'Проверьте даты и время отсутствия',
  [ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT]:
    'У сотрудника уже есть отсутствие без даты окончания — сначала укажите, когда оно закончилось',
  [ErrorCode.ABSENCE_STATUS_CONFLICT]: 'По этой заявке уже принято решение — обновите список',
  [ErrorCode.ABSENCE_APPROVAL_REQUIRED]:
    'Оформить отсутствие без согласования может только кадровик или администратор',
  [ErrorCode.LETTER_PDF_NOT_READY]:
    'PDF-копия документа ещё не готова — дождитесь конвертации или проверьте документ',
  [ErrorCode.LETTER_SIGNED_SCAN_REQUIRED]:
    'Приложите скан подписанного письма, чтобы отправить его по почте',
  [ErrorCode.LETTER_MAIL_NOT_CONFIGURED]:
    'Отправка по почте не настроена — воспользуйтесь «Отправлено иначе» или включите почту',
  [ErrorCode.LETTER_SIGNERS_NOT_CONFIGURED]:
    'Не настроены подписанты исходящих — укажите их в окне или в настройках компании',
  [ErrorCode.LETTER_DOCUMENT_REQUIRED]: 'Приложите основной документ письма перед отправкой',
  [ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT]:
    'Главную страницу успел обновить другой редактор — загрузите свежую версию',
  [ErrorCode.KB_PROJECT_SPACE_EXISTS]: 'У этого проекта уже есть своя база знаний',
  [ErrorCode.KB_SPACE_ARCHIVED]: 'База знаний в архиве — сначала восстановите её',
  [ErrorCode.KB_SPACE_READ_ONLY]: 'База знаний открыта только для чтения',
  [ErrorCode.KB_PAGE_CYCLE]: 'Раздел нельзя перенести внутрь самого себя или своего подраздела',
  [ErrorCode.KB_DEPTH_LIMIT]: 'Достигнута максимальная глубина вложенности (12 уровней)',
  [ErrorCode.KB_SPACE_LIMIT]: 'Достигнут предел числа страниц в этой базе знаний',
  [ErrorCode.KB_PAGE_NOT_EMPTY]:
    'Нельзя удалить непустой раздел — сначала удалите или перенесите вложенные страницы',
  [ErrorCode.KB_VERSION_CONFLICT]: 'Статью уже обновил другой сотрудник — загрузите свежую версию',
  [ErrorCode.KB_PARENT_INVALID]: 'Выбранный родительский раздел недоступен или находится в архиве',
  [ErrorCode.KB_FOLDER_STATUS_INVALID]: 'Папку нельзя сохранить как черновик',
  [ErrorCode.KB_ACCESS_SUBJECT_INVALID]: 'Выбранная роль, подразделение или сотрудник недоступны',
  [ErrorCode.KB_FILE_TOO_LARGE]: 'Файл больше 25 МБ — выберите файл меньшего размера',
  [ErrorCode.KB_FILE_LIMIT]: 'К одной статье можно прикрепить не больше 100 файлов',
  [ErrorCode.REGISTRY_NOT_FOUND]: 'Реестр или строка не найдены',
  [ErrorCode.REGISTRY_NAME_TAKEN]: 'Реестр с таким названием уже существует',
  [ErrorCode.REGISTRY_ARCHIVED]: 'Реестр в архиве — сначала восстановите его',
  [ErrorCode.REGISTRY_FIELDS_REQUIRED]: 'Заполните обязательные колонки строки реестра',
  [ErrorCode.REGISTRY_SCOPE_FORBIDDEN]: 'Выбранная рамка контекста недоступна',
  [ErrorCode.REGISTRY_APPEND_ONLY]:
    'Удаление строк запрещено настройками реестра — меняйте статус через атрибуты',
  [ErrorCode.TASK_PARENT_CLOSED]:
    'Нельзя прикреплять или откреплять подзадачи у закрытой родительской задачи',
  [ErrorCode.TASK_CLOSED_REPARENT]:
    'Нельзя изменить родителя у закрытой задачи — сначала верните её в работу',
  [ErrorCode.TASK_CLOSED_TYPE_CHANGE]: 'Нельзя изменить тип закрытой задачи',
  [ErrorCode.STAGE_FIELD_READ_ONLY]: 'Поле закрыто от редактирования на текущем статусе',
  [ErrorCode.REPORT_NOT_FOUND]: 'Отчёт не найден или недоступен',
  [ErrorCode.REPORT_FOLDER_NOT_FOUND]: 'Папка отчётов не найдена',
  [ErrorCode.REPORT_FOLDER_NAME_TAKEN]: 'Папка с таким названием уже существует на этом уровне',
  [ErrorCode.REPORT_FOLDER_CYCLE]: 'Папку нельзя перенести в саму себя или свою подпапку',
  [ErrorCode.REPORT_FOLDER_DEPTH_LIMIT]: 'Достигнута максимальная глубина вложенности папок (5)',
  [ErrorCode.REPORT_FORBIDDEN]: 'Недостаточно прав для этого действия с отчётом',
  [ErrorCode.REPORT_REVISION_CONFLICT]:
    'Отчёт успел обновить другой сотрудник — загрузите свежую версию',
  [ErrorCode.REPORT_QUERY_FIELD_INVALID]:
    'Выбранное поле недоступно для этого источника данных отчёта',
  [ErrorCode.REPORT_QUERY_TIMEOUT]: 'Превышено время расчёта виджета — сузьте период или фильтры',
  [ErrorCode.REPORT_MEDIA_INVALID_TYPE]:
    'Поддерживаются только изображения PNG, JPEG, WebP или GIF',
  [ErrorCode.REPORT_MEDIA_TOO_LARGE]: 'Изображение больше 15 МБ — выберите файл меньшего размера',
  [ErrorCode.REPORT_MEDIA_LIMIT]: 'Достигнут предел изображений в одном отчёте (100 файлов)',
  [ErrorCode.STORAGE_FILE_PROTECTED]:
    'Файлы официальных зарегистрированных писем защищены от удаления',
  [ErrorCode.STORAGE_REINDEX_IN_PROGRESS]:
    'Обновление индекса хранилища уже выполняется — подождите немного',
  [ErrorCode.STORAGE_NOTIFY_RATE_LIMITED]:
    'Уведомление этому сотруднику уже отправлялось в последние 24 часа',
  [ErrorCode.RESOURCE_TYPE_NAME_TAKEN]: 'Тип ресурса с таким названием уже существует',
  [ErrorCode.RESOURCE_TYPE_IN_USE]:
    'Тип ресурса используется активными ресурсами или открытыми бронями',
  [ErrorCode.RESOURCE_UNAVAILABLE]: 'Ресурс сейчас недоступен для бронирования',
  [ErrorCode.RESOURCE_CAPACITY_IN_USE]:
    'Нельзя уменьшить количество: в активных бронях занято больше единиц',
  [ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS]: 'У ресурса есть активные или будущие бронирования',
  [ErrorCode.RESOURCE_BOOKING_CONFLICT]: 'Выбранное время уже занято другим бронированием',
  [ErrorCode.CALENDAR_EVENT_NOT_FOUND]: 'Встреча не найдена или недоступна',
  [ErrorCode.CALENDAR_EVENT_CANCELLED]: 'Встреча уже отменена',
  [ErrorCode.CALENDAR_COMPANY_EVENT_FORBIDDEN]: 'Нет права публиковать события компании',
  [ErrorCode.RESOURCE_BOOKING_INVALID_STATE]: 'Это действие недоступно для текущего статуса брони',
  [ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT]:
    'Связанное бронирование можно изменять только из основной брони',
  [ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED]:
    'Для этого типа ресурсов нельзя оформлять бессрочную выдачу',
  [ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED]: 'Для этого типа ресурсов отключён количественный пул',
  [ErrorCode.MAIL_NOT_CONFIGURED]: 'Системная почта не настроена — обратитесь к администратору',
};
