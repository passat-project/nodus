/* eslint-disable nodus-internal/max-lines-warn -- таблица «код → HTTP» одним блоком (#1097, #435): разбивка по файлам разорвала бы сверку с каталогом ErrorCode и спрятала бы пропущенный код */
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PinoLogger } from 'nestjs-pino';
import { ZodError } from 'zod';
import { ErrorCode, type ApiErrorResponse } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { isRetryableTransactionError } from '../database/transaction-runner.js';
import { DomainException } from './domain-exception.js';

/** Единый текст 5xx наружу: реальные детали — только в лог (api-conventions, I7; #538). */
const INTERNAL_ERROR_MESSAGE = 'Internal server error';

/** HTTP-статус для системного кода (канон формата — api-conventions.md). */
const CODE_TO_STATUS: Record<ErrorCode, number> = {
  [ErrorCode.VALIDATION_FAILED]: HttpStatus.BAD_REQUEST,
  [ErrorCode.UNAUTHENTICATED]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ErrorCode.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.RATE_LIMITED]: HttpStatus.TOO_MANY_REQUESTS,
  [ErrorCode.INTERNAL_ERROR]: HttpStatus.INTERNAL_SERVER_ERROR,
  // Системные коды фреймворк-ошибок (#535): лимит multipart/bodyLimit — 413;
  // чужой content-type у JSON-маршрута — 415.
  [ErrorCode.PAYLOAD_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.UNSUPPORTED_MEDIA_TYPE]: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  // Доменные коды с нестандартным статусом (остальные доменные → 400 ниже).
  [ErrorCode.AUTH_INVALID_CREDENTIALS]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.AUTH_SESSION_INVALID]: HttpStatus.UNAUTHORIZED,
  // Вход приглашённого до активации (#101, O1): учётка есть, пароля нет.
  [ErrorCode.AUTH_ACCOUNT_NOT_ACTIVATED]: HttpStatus.FORBIDDEN,
  // Одноразовые ссылки приглашения/сброса (#101): негодная/просроченная/
  // отозванная — 400, израсходованная — 409 (UI показывает разный текст).
  [ErrorCode.INVITATION_INVALID]: HttpStatus.BAD_REQUEST,
  [ErrorCode.INVITATION_EMAIL_MISMATCH]: HttpStatus.BAD_REQUEST,
  [ErrorCode.INVITATION_ALREADY_USED]: HttpStatus.CONFLICT,
  [ErrorCode.PASSWORD_RESET_INVALID]: HttpStatus.BAD_REQUEST,
  [ErrorCode.DIRECTORY_EMAIL_TAKEN]: HttpStatus.CONFLICT,
  // Ссылка оргструктуры (руководитель/подразделение/должность) негодна — 400
  // с details { field, reason } (#441).
  [ErrorCode.DIRECTORY_REFERENCE_INVALID]: HttpStatus.BAD_REQUEST,
  [ErrorCode.DIRECTORY_POSITION_IN_USE]: HttpStatus.CONFLICT,
  [ErrorCode.DIRECTORY_POSITION_EXISTS]: HttpStatus.CONFLICT,
  // Себя уволить нельзя (#923) — правило состояния, не 400-валидация входа.
  [ErrorCode.DIRECTORY_SELF_DEACTIVATE]: HttpStatus.CONFLICT,
  [ErrorCode.DIRECTORY_SELF_RESET]: HttpStatus.CONFLICT,
  // Открепить управленческое подразделение в корень нельзя (#982): значение
  // parentId технически корректно, но состояние структуры такое не допускает.
  [ErrorCode.DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN]: HttpStatus.CONFLICT,
  // Удаление юридического подразделения запрещено (#881) — конфликт состояния.
  [ErrorCode.DIRECTORY_DEPARTMENT_LEGAL_FORBIDDEN]: HttpStatus.CONFLICT,
  // Удаление единственной личной стадии «Моего плана» — конфликт состояния.
  [ErrorCode.TASK_LAST_STAGE]: HttpStatus.CONFLICT,
  // Маршрут задачи (ADR-0020): переход недоступен / гейт не пройден — конфликт
  // состояния (запрос корректен, задача сейчас так не ходит).
  [ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED]: HttpStatus.CONFLICT,
  [ErrorCode.WORKFLOW_TRANSITION_BLOCKED]: HttpStatus.CONFLICT,
  // Окно перехода (#380): состав введённого не совпал с настройкой — 422.
  [ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.WORKFLOW_OVERRIDE_REASON_REQUIRED]: HttpStatus.BAD_REQUEST,
  // Обход запрещён настройкой проверки (#635) — права не помогут: 403.
  [ErrorCode.WORKFLOW_GATE_OVERRIDE_FORBIDDEN]: HttpStatus.FORBIDDEN,
  // Нумерация (#55, Р2): у типа нет серии — конфликт конфигурации.
  [ErrorCode.WORKFLOW_NUMBERING_NOT_CONFIGURED]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_PARENT_CYCLE]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_TIMER_NOT_RUNNING]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_TIME_DATE_IN_FUTURE]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Вложения задачи (#495): файл >200 МБ — 413; лимит 20 файлов и закрытая задача — 409.
  [ErrorCode.TASK_ATTACHMENT_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.TASK_ATTACHMENT_LIMIT]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_CLOSED_ATTACHMENTS]: HttpStatus.CONFLICT,
  // Вложения (#57, ADR-0013): лимит файла чата — 413; переполнение трея и
  // несовпадение размера — 400; карантин — 410 (файл был, больше не отдаётся).
  [ErrorCode.CHAT_ATTACHMENT_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.CHAT_ATTACHMENT_TOO_MANY]: HttpStatus.BAD_REQUEST,
  // Файл стикера не прошёл magic bytes/лимит (#143): формат — 400 (выбор
  // файла), превышение размера — отдельно переводится в 413 в сервисе.
  [ErrorCode.CHAT_STICKER_INVALID]: HttpStatus.BAD_REQUEST,
  // Отправка в личный чат с уволенным сотрудником запрещена (#1686).
  [ErrorCode.CHAT_PEER_DEACTIVATED]: HttpStatus.CONFLICT,
  // Аватар не прошёл проверку (#186): формат — 400; превышение 10 МБ —
  // отдельно переводится в 413 в сервисе.
  [ErrorCode.FILE_AVATAR_INVALID]: HttpStatus.BAD_REQUEST,
  // Пиксельный потолок аватара (#725): файл корректен, действовать нельзя —
  // 400, интерфейс показывает причину по отдельному коду.
  [ErrorCode.FILE_AVATAR_TOO_LARGE_RESOLUTION]: HttpStatus.BAD_REQUEST,
  // «Важные сообщения» (#100): лимит и потолок группы — конфликт политики
  // (не валидация поля: значение корректно, действовать нельзя).
  [ErrorCode.CHAT_URGENT_LIMIT_EXCEEDED]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_URGENT_GROUP_TOO_LARGE]: HttpStatus.CONFLICT,
  // Лимит участников беседы (#186): значение корректно, действовать нельзя —
  // конфликт политики, но 400 читается понятнее в API-клиенте.
  [ErrorCode.CHAT_MEMBERS_LIMIT_REACHED]: HttpStatus.BAD_REQUEST,
  // Опросы (#1121): закрыт/переголосование запрещено/правка после голосов —
  // конфликт состояния; неверный вариант — 400 (выбор клиента).
  [ErrorCode.CHAT_POLL_CLOSED]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_REVOTE_DISABLED]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_OPTION_INVALID]: HttpStatus.BAD_REQUEST,
  [ErrorCode.CHAT_POLL_EDIT_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_OPTIONS_LIMIT]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_OPTION_DUPLICATE]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_USER_OPTIONS_LIMIT]: HttpStatus.CONFLICT,
  [ErrorCode.CHAT_POLL_FORWARD_FORBIDDEN]: HttpStatus.BAD_REQUEST,
  [ErrorCode.CHAT_POLL_ADD_OPTION_DISABLED]: HttpStatus.FORBIDDEN,
  // Создание опроса в личной переписке запрещено (#1793): как пересылка — 400.
  [ErrorCode.CHAT_POLL_DIRECT_FORBIDDEN]: HttpStatus.BAD_REQUEST,
  [ErrorCode.FILE_SIZE_MISMATCH]: HttpStatus.BAD_REQUEST,
  [ErrorCode.FILE_QUARANTINED]: HttpStatus.GONE,
  // Range за пределами файла (#1005): протокол требует 416 и Content-Range.
  [ErrorCode.FILE_RANGE_NOT_SATISFIABLE]: HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
  // Офисный просмотр (#138): движок выключен — 503 (не ошибка клиента, деградация),
  // неподдерживаемый формат и превышение потолка — 400 (выбор файла).
  [ErrorCode.FILE_OFFICE_DISABLED]: HttpStatus.SERVICE_UNAVAILABLE,
  [ErrorCode.FILE_OFFICE_UNSUPPORTED]: HttpStatus.BAD_REQUEST,
  [ErrorCode.FILE_OFFICE_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  // Текст вложения для ассистента (#922): потолок — 413, формат — 415,
  // неразбираемый/защищённый документ — 422, таймаут извлечения — 504.
  [ErrorCode.FILE_TEXT_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.FILE_TEXT_UNSUPPORTED]: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  [ErrorCode.FILE_TEXT_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FILE_TEXT_TIMEOUT]: HttpStatus.GATEWAY_TIMEOUT,
  // Конфиденциальное письмо: текст не отдаётся ИИ ни при каком режиме (#922).
  [ErrorCode.FILE_TEXT_FORBIDDEN]: HttpStatus.FORBIDDEN,
  // Редактор маршрутов (#378, ADR-0021): конфликт версии — 409; невалидный
  // документ и обязательный перенос — 422 (семантика документа, не поля);
  // блокировки системного типа и занятое имя — 409.
  [ErrorCode.WORKFLOW_VERSION_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.WORKFLOW_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.WORKFLOW_MIGRATION_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Шаг кнопки (#634): состояние записей не дало выполнить шаг — конфликт.
  [ErrorCode.WORKFLOW_STEP_FAILED]: HttpStatus.CONFLICT,
  [ErrorCode.PROCESS_TYPE_SYSTEM_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.PROCESS_TYPE_NAME_TAKEN]: HttpStatus.CONFLICT,
  // Типы процессов (#432): доступ к типу — 403; не хватает обязательных при
  // создании полей и негодное скрытое значение — 422 (семантика запроса);
  // привязка атрибута к чужому типу — 422.
  [ErrorCode.PROCESS_TYPE_FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROCESS_TYPE_DATE_IN_PAST]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROCESS_TYPE_PRESET_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROCESS_TYPE_FOLDER_KIND_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.CUSTOM_FIELD_BINDING_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // CRM (#460): занятый УНП и мутация архивного контрагента — конфликт
  // состояния (запрос корректен, запись сейчас так менять нельзя).
  [ErrorCode.CRM_UNP_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.CRM_COUNTERPARTY_ARCHIVED]: HttpStatus.CONFLICT,
  // Удаление связанного контрагента — конфликт состояния (архив вместо удаления).
  [ErrorCode.CRM_COUNTERPARTY_IN_USE]: HttpStatus.CONFLICT,
  [ErrorCode.CRM_CONTACT_IN_USE]: HttpStatus.CONFLICT,
  // Письма (#55): повторная регистрация, удаление/правка не в том состоянии —
  // конфликт состояния; негодный ввод регистрации — 422 (семантика значения).
  [ErrorCode.LETTER_ALREADY_REGISTERED]: HttpStatus.CONFLICT,
  [ErrorCode.LETTER_REGISTRATION_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.LETTER_NOT_DELETABLE]: HttpStatus.CONFLICT,
  [ErrorCode.LETTER_NOT_EDITABLE]: HttpStatus.CONFLICT,
  // Подтверждение связи «ответ на» (#56) — негодное значение, не конфликт.
  [ErrorCode.LETTER_RELATION_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Исходящие письма (#464): PDF ещё готовится — конфликт состояния;
  // отсутствующие документ/скан/почта/подписанты — 422.
  [ErrorCode.LETTER_PDF_NOT_READY]: HttpStatus.CONFLICT,
  [ErrorCode.LETTER_SIGNED_SCAN_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.LETTER_MAIL_NOT_CONFIGURED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.LETTER_SIGNERS_NOT_CONFIGURED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.LETTER_DOCUMENT_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Кастомные поля (#431, ADR-0029): невалидное значение и неверная привязка
  // (архив/глобальная) — 422 (семантика значения, не форма запроса); имя,
  // лимит и несовместимая смена типа — конфликт состояния; справочники —
  // конфликт.
  [ErrorCode.CUSTOM_FIELD_VALUE_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.CUSTOM_FIELD_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.CUSTOM_FIELD_NAME_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE]: HttpStatus.CONFLICT,
  [ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE]: HttpStatus.CONFLICT,
  [ErrorCode.CUSTOM_FIELD_LIMIT_REACHED]: HttpStatus.CONFLICT,
  // Формулы ячейки (#632): AST/тип/источник/лимит — семантика тела, не форма.
  [ErrorCode.FORMULA_AST_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FORMULA_TYPE_MISMATCH]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FORMULA_SOURCE_FORBIDDEN]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FORMULA_LIMIT_EXCEEDED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FORMULA_CELL_LOCKED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.FIELD_LOCKED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_CONTAINER_MISSING]: HttpStatus.CONFLICT,
  [ErrorCode.NUMBER_CONTAINER_UNREACHABLE]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_RULE_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.NUMBER_NEXT_BACKWARDS]: HttpStatus.CONFLICT,
  [ErrorCode.COUNTER_FORMULA_FORBIDDEN]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_CELL_IMMUTABLE]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_SEGMENT_EMPTY]: HttpStatus.CONFLICT,
  [ErrorCode.NUMBER_SEGMENT_UNSUPPORTED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_TRIGGER_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.NUMBER_BACKFILL_STALE]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_FIELDS_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Состав задачи секретного проекта (#674): запрос корректен, но выбранные
  // сотрудники не могут получать задачи — 422, чтобы клиент показал причину.
  [ErrorCode.PROJECT_TASK_MEMBERS_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Состав проекта (#714): снятие/понижение держателя ролей в задачах и
  // выдача наблюдателя участнику из задач открытого проекта — 422 с
  // понятной причиной, а не общая валидация формы.
  [ErrorCode.PROJECT_MEMBER_HAS_TASKS]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_MEMBER_ALREADY_PARTICIPANT]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Маршрут и системный архив проекта (#856): архивный/незавершённый — 422,
  // повторная архивация или возврат неархивного — 409 Conflict.
  [ErrorCode.PROJECT_ARCHIVED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_NOT_COMPLETED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_ALREADY_ARCHIVED]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NOT_ARCHIVED]: HttpStatus.CONFLICT,
  // Дерево папок, стартовая форма и схема проекта (#468, #38, ADR-0065).
  [ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_FOLDER_TREE_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_SCHEME_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_SCHEME_PASSED_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_SCHEME_REASON_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_COMPOSITION_EMPTY]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.DICTIONARY_SYSTEM_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.DICTIONARY_ITEM_NAME_TAKEN]: HttpStatus.CONFLICT,
  // Права доступа модулей (#379, ADR-0034): неизменяемая роль администратора —
  // конфликт состояния; выдача права, которого нет у актора, — запрет.
  [ErrorCode.ROLE_LOCKED]: HttpStatus.CONFLICT,
  [ErrorCode.ROLE_PERMISSION_NOT_HELD]: HttpStatus.FORBIDDEN,
  [ErrorCode.ROLE_LAST_ADMIN]: HttpStatus.CONFLICT,
  // Дерево проекта (#467): негодный узел (не найден/чужой проект/не тот
  // проект задачи) — 422 без оракула; цикл переноса, непустой узел, занятый
  // шифр, лимит структуры и архивный вид/занятое имя вида — конфликт
  // состояния (запрос корректен, действовать сейчас нельзя).
  [ErrorCode.PROJECT_NODE_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_NODE_CYCLE]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NODE_NOT_EMPTY]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NODE_CODE_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NODE_LIMIT_REACHED]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NODE_KIND_ARCHIVED]: HttpStatus.CONFLICT,
  [ErrorCode.PROJECT_NODE_KIND_NAME_TAKEN]: HttpStatus.CONFLICT,
  // Обязательные поля формы вида и негодная форма — 422 (как
  // PROCESS_TYPE_FIELDS_REQUIRED): запрос неполон/неверен, а не конфликтует
  // с состоянием (#556).
  [ErrorCode.PROJECT_NODE_FIELDS_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_NODE_KIND_FORM_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.PROJECT_TYPE_FORM_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Вид не входит в допустимые виды типа проекта — 422 (как not_in_type
  // атрибутов): запрос корректен, но вид этому типу не назначен (#556).
  [ErrorCode.PROJECT_NODE_KIND_NOT_ALLOWED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // ИИ-агент (#889): не настроен провайдер/модель и «нечего отменять» —
  // конфликт состояния портала (409), а не ошибка клиента; провайдер не
  // найден — 404; провайдер не ответил на проверке соединения — 502
  // (деградация внешнего сервиса, портал продолжает работать).
  [ErrorCode.ASSISTANT_PROVIDER_NOT_CONFIGURED]: HttpStatus.CONFLICT,
  [ErrorCode.ASSISTANT_PROVIDER_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.ASSISTANT_RUN_ALREADY_FINISHED]: HttpStatus.CONFLICT,
  [ErrorCode.ASSISTANT_PROVIDER_UNAVAILABLE]: HttpStatus.BAD_GATEWAY,
  // MCP-сервер (#902): не найден — 404. Сбой проверки соединения — не ошибка
  // HTTP-конвейера: ответ проверки приходит данными `ok: false`.
  [ErrorCode.ASSISTANT_MCP_NOT_FOUND]: HttpStatus.NOT_FOUND,
  // Голосовой ввод ассистента (#1300): аудио вне лимитов/формата и сбой STT.
  [ErrorCode.ASSISTANT_VOICE_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.ASSISTANT_VOICE_TOO_LONG]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.ASSISTANT_VOICE_UNREADABLE]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.ASSISTANT_VOICE_UNSUPPORTED]: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  [ErrorCode.ASSISTANT_STT_UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  [ErrorCode.ASSISTANT_STT_FAILED]: HttpStatus.BAD_GATEWAY,
  // Поиск (#952): statement_timeout — сервис не успел, клиент может уточнить
  // запрос и повторить (504, не 500: состояние портала исправно).
  [ErrorCode.SEARCH_TIMEOUT]: HttpStatus.GATEWAY_TIMEOUT,
  // Списки с расширением (#435): негодное поле/оператор — 422 (вход).
  [ErrorCode.LIST_FIELD_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Выгрузка списка (#435): колонку CSV собрать не удалось — 422 (вход).
  [ErrorCode.LIST_EXPORT_COLUMN_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Отсутствия (#1097): чужая причина — 403; негодный сотрудник/заместитель и
  // период против правил причины — 422 (семантика значения); второй открытый
  // период — конфликт состояния.
  [ErrorCode.ABSENCE_TYPE_NOT_ALLOWED]: HttpStatus.FORBIDDEN,
  [ErrorCode.ABSENCE_EMPLOYEE_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.ABSENCE_PERIOD_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.ABSENCE_STATUS_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.ABSENCE_APPROVAL_REQUIRED]: HttpStatus.FORBIDDEN,
  // Главная (#1201): раскладку обновил другой редактор — 409 Conflict.
  [ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT]: HttpStatus.CONFLICT,
  // База знаний (#1208, ADR-0059): конфликты дерева/версий/архива — 409;
  // негодный родитель/статус папки/субъект доступа — 422; файл > 25 МБ — 413.
  [ErrorCode.KB_PROJECT_SPACE_EXISTS]: HttpStatus.CONFLICT,
  [ErrorCode.KB_SPACE_ARCHIVED]: HttpStatus.CONFLICT,
  [ErrorCode.KB_SPACE_READ_ONLY]: HttpStatus.CONFLICT,
  [ErrorCode.KB_PAGE_CYCLE]: HttpStatus.CONFLICT,
  [ErrorCode.KB_DEPTH_LIMIT]: HttpStatus.CONFLICT,
  [ErrorCode.KB_SPACE_LIMIT]: HttpStatus.CONFLICT,
  [ErrorCode.KB_PAGE_NOT_EMPTY]: HttpStatus.CONFLICT,
  [ErrorCode.KB_VERSION_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.KB_PARENT_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.KB_FOLDER_STATUS_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.KB_ACCESS_SUBJECT_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.KB_FILE_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.KB_FILE_LIMIT]: HttpStatus.CONFLICT,
  // Реестры (#636): отсутствие — 404; дубль/архив — 409;
  // незаполненные обязательные поля и недоступная рамка — 422.
  [ErrorCode.REGISTRY_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.REGISTRY_NAME_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.REGISTRY_ARCHIVED]: HttpStatus.CONFLICT,
  [ErrorCode.REGISTRY_FIELDS_REQUIRED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REGISTRY_SCOPE_FORBIDDEN]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REGISTRY_APPEND_ONLY]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_PARENT_CLOSED]: HttpStatus.CONFLICT,
  [ErrorCode.TASK_CLOSED_TYPE_CHANGE]: HttpStatus.CONFLICT,
  [ErrorCode.STAGE_FIELD_READ_ONLY]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Отчёты и BI-конструктор (#1466): отсутствие/нет доступа — 404 без оракула;
  // дубль папки/ревизия/лимит медиа — 409; невалидные поля/цикл/глубина/MIME — 422;
  // таймаут BI-запроса — 504.
  [ErrorCode.REPORT_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.REPORT_FOLDER_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.REPORT_FOLDER_NAME_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.REPORT_FOLDER_CYCLE]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REPORT_FOLDER_DEPTH_LIMIT]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REPORT_FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ErrorCode.REPORT_REVISION_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.REPORT_QUERY_FIELD_INVALID]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REPORT_QUERY_TIMEOUT]: HttpStatus.GATEWAY_TIMEOUT,
  [ErrorCode.REPORT_MEDIA_INVALID_TYPE]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.REPORT_MEDIA_TOO_LARGE]: HttpStatus.PAYLOAD_TOO_LARGE,
  [ErrorCode.REPORT_MEDIA_LIMIT]: HttpStatus.CONFLICT,
  // Управление хранилищем (#1238): официальное письмо защищено — 409,
  // повторная переиндексация — 409, троттлинг уведомлений сотрудника — 429.
  [ErrorCode.STORAGE_FILE_PROTECTED]: HttpStatus.CONFLICT,
  [ErrorCode.STORAGE_REINDEX_IN_PROGRESS]: HttpStatus.CONFLICT,
  [ErrorCode.STORAGE_NOTIFY_RATE_LIMITED]: HttpStatus.TOO_MANY_REQUESTS,
  // Календарь и ресурсы компании (#470): конфликты имени/использования/занятости/
  // перехода статуса и родительской брони — 409; запрет бессрочной выдачи
  // и количества > 1 для типа ресурса — 422.
  [ErrorCode.RESOURCE_TYPE_NAME_TAKEN]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_TYPE_IN_USE]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_UNAVAILABLE]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_CAPACITY_IN_USE]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_BOOKING_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.CALENDAR_EVENT_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.CALENDAR_EVENT_CANCELLED]: HttpStatus.CONFLICT,
  [ErrorCode.CALENDAR_COMPANY_EVENT_FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ErrorCode.RESOURCE_BOOKING_INVALID_STATE]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT]: HttpStatus.CONFLICT,
  [ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED]: HttpStatus.UNPROCESSABLE_ENTITY,
  [ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED]: HttpStatus.UNPROCESSABLE_ENTITY,
  // Системная почта (#991, #1486): сервис недоступен, пока почта не настроена.
  [ErrorCode.MAIL_NOT_CONFIGURED]: HttpStatus.SERVICE_UNAVAILABLE,
};

/** Код для HTTP-исключений Nest/Fastify (400 у нас — всегда валидация входа). */
const STATUS_TO_CODE: Record<number, ErrorCode> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_FAILED,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  // Фреймворк/плагины Fastify (#535): лимит multipart/bodyLimit и чужой
  // content-type — до этого уходили в фолбэк VALIDATION_FAILED, и статус
  // противоречил коду в теле ответа.
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
};

/**
 * Глобальный фильтр: любая ошибка → единый `{ code, message, details?, traceId }`.
 * DomainException маппится по коду (доменные `MODULE_REASON` по умолчанию → 400),
 * непредвиденное → 500 INTERNAL_ERROR без деталей наружу (error-details safety).
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(DomainExceptionFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const traceId = String(request.id);

    const { status, body } = this.toResponse(exception, traceId);
    void reply.status(status).send(body);
  }

  /** Известные ошибки Prisma → безопасные коды контракта (без SQL наружу). */
  private fromPrismaError(
    exception: InstanceType<typeof Prisma.PrismaClientKnownRequestError>,
    traceId: string,
  ): { status: number; body: ApiErrorResponse } {
    this.logger.warn({ traceId, prismaCode: exception.code }, exception.message);
    // Конфликт сериализации / deadlock: Prisma P2034 (OPS-06) и raw SQL P2010 (@prisma/adapter-pg, #1109).
    if (
      exception.code === 'P2034' ||
      (exception.code === 'P2010' && isRetryableTransactionError(exception))
    ) {
      return {
        status: HttpStatus.CONFLICT,
        body: {
          code: ErrorCode.CONFLICT,
          message: 'Concurrent update conflict, please retry',
          traceId,
        },
      };
    }
    switch (exception.code) {
      case 'P2002': // уникальное ограничение
        return {
          status: HttpStatus.CONFLICT,
          body: {
            code: ErrorCode.CONFLICT,
            message: 'A record with this value already exists',
            details: { fields: (exception.meta?.target as string[]) ?? [] },
            traceId,
          },
        };
      case 'P2025': // запись не найдена
        return {
          status: HttpStatus.NOT_FOUND,
          body: { code: ErrorCode.NOT_FOUND, message: 'Record not found', traceId },
        };
      case 'P2003': // FK-ограничение
        return {
          status: HttpStatus.BAD_REQUEST,
          body: {
            code: ErrorCode.VALIDATION_FAILED,
            message: 'Referenced record does not exist',
            traceId,
          },
        };
      case 'P2023': // невалидный UUID / формат колонки БД (OPS-06)
        return {
          status: HttpStatus.BAD_REQUEST,
          body: {
            code: ErrorCode.VALIDATION_FAILED,
            message: 'Invalid identifier format',
            traceId,
          },
        };
      case 'P2024': // таймаут ожидания соединения из пула БД (OPS-06)
        return {
          status: HttpStatus.SERVICE_UNAVAILABLE,
          body: {
            code: ErrorCode.INTERNAL_ERROR,
            message: 'Service temporarily unavailable',
            traceId,
          },
        };
      default:
        this.logger.error({ traceId, err: exception }, 'Unhandled Prisma error');
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          body: {
            code: ErrorCode.INTERNAL_ERROR,
            message: INTERNAL_ERROR_MESSAGE,
            traceId,
          },
        };
    }
  }

  /** Ошибка Fastify-плагина: объект со числовым statusCode (не Nest HttpException). */
  private isFastifyError(exception: unknown): exception is { statusCode: number; message: string } {
    return (
      typeof exception === 'object' &&
      exception !== null &&
      !(exception instanceof HttpException) &&
      'statusCode' in exception &&
      typeof (exception as { statusCode: unknown }).statusCode === 'number' &&
      (exception as { statusCode: number }).statusCode >= 400 &&
      (exception as { statusCode: number }).statusCode < 600
    );
  }

  private toResponse(
    exception: unknown,
    traceId: string,
  ): { status: number; body: ApiErrorResponse } {
    if (exception instanceof DomainException) {
      const status =
        exception.httpStatus ??
        CODE_TO_STATUS[exception.code as ErrorCode] ??
        HttpStatus.BAD_REQUEST; // доменные MODULE_REASON по умолчанию — 400
      this.logger.warn(
        { traceId, code: exception.code, details: exception.details },
        exception.message,
      );
      return {
        status,
        body: {
          code: exception.code,
          message: exception.message,
          ...(exception.details ? { details: exception.details } : {}),
          traceId,
        },
      };
    }

    if (exception instanceof ZodError) {
      // Защитная ветка: канон — ZodValidationPipe бросает DomainException сам,
      // но «голый» ZodError с границы тоже маппим в единый формат.
      return {
        status: HttpStatus.BAD_REQUEST,
        body: {
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Validation failed',
          details: {
            issues: exception.issues.map((issue) => ({
              path: issue.path.join('.'),
              code: issue.code,
              message: issue.message,
            })),
          },
          traceId,
        },
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrismaError(exception, traceId);
    }

    // Ошибки Fastify-плагинов (например @fastify/rate-limit): не Nest-исключения,
    // но несут statusCode — маппим в единый формат, а не в 500. Для 5xx наружу
    // только единый текст: message плагина может содержать внутренности (#538).
    if (this.isFastifyError(exception)) {
      const status = exception.statusCode;
      const serverError = status >= HttpStatus.INTERNAL_SERVER_ERROR;
      const code = serverError
        ? ErrorCode.INTERNAL_ERROR
        : (STATUS_TO_CODE[status] ?? ErrorCode.VALIDATION_FAILED);
      if (serverError) {
        this.logger.error({ traceId, err: exception }, exception.message);
      }
      return {
        status,
        body: {
          code,
          message: serverError ? INTERNAL_ERROR_MESSAGE : exception.message,
          traceId,
        },
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const serverError = status >= HttpStatus.INTERNAL_SERVER_ERROR;
      const code = serverError
        ? ErrorCode.INTERNAL_ERROR
        : (STATUS_TO_CODE[status] ?? ErrorCode.VALIDATION_FAILED);
      if (serverError) {
        this.logger.error({ traceId, err: exception }, exception.message);
      }
      return {
        status,
        body: {
          code,
          message: serverError ? INTERNAL_ERROR_MESSAGE : exception.message,
          traceId,
        },
      };
    }

    // Непредвиденное: детали только в лог, наружу — без внутренностей.
    this.logger.error({ traceId, err: exception }, 'Unhandled exception');
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: {
        code: ErrorCode.INTERNAL_ERROR,
        message: INTERNAL_ERROR_MESSAGE,
        traceId,
      },
    };
  }
}
