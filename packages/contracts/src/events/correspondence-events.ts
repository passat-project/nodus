import { z } from 'zod';

import { LETTER_LIMITS } from '../correspondence/letter-registration.schemas.js';
import {
  letterRelationActionSchema,
  letterRelationKindSchema,
  letterSourceSchema,
} from '../correspondence/letter.schemas.js';
import { letterDirectionSchema } from '../workflows/process-type.schemas.js';
import {
  stageOutcomeSchema,
  taskSystemStateSchema,
} from '../workflows/workflow-primitives.schemas.js';

/**
 * Каталог доменных событий модуля correspondence (#55, I9; каталог
 * api-conventions.md, только расширяется; префикс — модуль-владелец
 * `correspondence.*`). Payload минимальный: ссылки — id, подробности —
 * GET /letters/:id. Содержимое удалённого спама в события не попадает (Р12).
 */
export const CORRESPONDENCE_EVENTS = {
  /** Письмо поступило в «Новые» (вручную или почтой #56). */
  LETTER_RECEIVED: 'correspondence.letter_received',
  /** Зарегистрировано: номер присвоен (Р1). */
  LETTER_REGISTERED: 'correspondence.letter_registered',
  /** Смена стадии маршрута письма (кнопка движка; блок чата — Р10). */
  LETTER_STAGE_CHANGED: 'correspondence.letter_stage_changed',
  /** Закрыто без регистрации (стадия «Не зарегистрировано»). */
  LETTER_CLOSED_UNREGISTERED: 'correspondence.letter_closed_unregistered',
  /** Правка регистрационных данных (В3, Р11): история карточки. */
  LETTER_UPDATED: 'correspondence.letter_updated',
  /** Нажатие действия без смены статуса (#633): окно записано, статус прежний.
   *  История письма и журнал читают этот тип (аудит Б3 — второй канал). */
  LETTER_ACTION_PRESSED: 'correspondence.letter_action_pressed',
  /** Прогресс раунда сбора «Кнопку жмут несколько» (#463): карточка перечитывает
   *  `press`, кольцо и кнопки. Категория письма — свой набор событий (как
   *  `task.press_*`), цикл раунда живёт в движке «Процессы». */
  LETTER_PRESS_UPDATED: 'correspondence.letter_press_updated',
  /** Участник сдал отметку сбора (#463): компактный блок в чате малых раундов. */
  LETTER_PRESS_SUBMITTED: 'correspondence.letter_press_submitted',
  /** Отметки возвращены на доработку (#463): адресное уведомление участникам. */
  LETTER_PRESS_RETURNED: 'correspondence.letter_press_returned',
  /** Кворум собран, но проверки кнопки не прошли (#463): отметка последнего
   *  сохранена, расписавшему нужно устранить причину и нажать самому. */
  LETTER_PRESS_COMPLETION_BLOCKED: 'correspondence.letter_press_completion_blocked',
  /** Старт адресного раунда сбора (#463): участникам «Нужно сдать». */
  LETTER_PRESS_STARTED: 'correspondence.letter_press_started',
  /** Состав участников письма (присоединение, адресат) — мост чата. */
  LETTER_PARTICIPANTS_CHANGED: 'correspondence.letter_participants_changed',
  /** Связь писем поставлена/заменена/снята (#461, Р6): история карточки
   *  (`relation_changed`), будущий граф #453. Актор — в meta, не в payload. */
  LETTER_RELATIONS_CHANGED: 'correspondence.letter_relations_changed',
  /** Удалено как спам (Р12). */
  LETTER_DELETED: 'correspondence.letter_deleted',
  /** Почтовый ящик не читается после нескольких неудачных попыток
   *  (аккумулятор порога, #56, В4). */
  MAIL_SYNC_FAILED: 'correspondence.mail_sync_failed',
  /** Запрос на постановку исходящего в SMTP-очередь (outbox-гарантия, DATA-11). */
  LETTER_SEND_REQUESTED: 'correspondence.letter_send_requested',
  /** Исходящее письмо не отправлено (финальный провал SMTP, #56 Р7 → #464). */
  LETTER_SEND_FAILED: 'correspondence.letter_send_failed',
  /** Исходящее отправлено (почтой или иным способом, #464). */
  LETTER_SENT: 'correspondence.letter_sent',
  /** Вложение загружено в существующее письмо (запуск PDF-производной, #464). */
  LETTER_ATTACHMENT_UPLOADED: 'correspondence.letter_attachment_uploaded',
  /** Изменился список держателей «требует моего действия» (#465): адресное
   *  обновление счётчика на иконке «Корреспонденция» и журналов. */
  LETTER_HOLDERS_CHANGED: 'correspondence.letter_holders_changed',
  /** Пересчитаны счётчики и часы поручений письма (#1454): обновляет журнал и карточку без F5. */
  LETTER_ASSIGNMENTS_UPDATED: 'correspondence.letter_assignments_updated',
} as const;

export type CorrespondenceEventType =
  (typeof CORRESPONDENCE_EVENTS)[keyof typeof CORRESPONDENCE_EVENTS];

export const letterReceivedPayloadSchema = z.object({
  letterId: z.uuid(),
  typeId: z.uuid(),
  direction: letterDirectionSchema,
  source: letterSourceSchema,
  /** Тема (null — без темы): превью уведомления «Поступило письмо» (#56). */
  subject: z.string().nullable(),
  /** Файлы письма — вход конвейера PDF-производных офисных документов.
   *  Почта приносит до `LETTER_LIMITS.mailFiles` вложений + тело + исходник
   *  (#56, Р12). */
  fileIds: z.array(z.uuid()).max(Math.max(LETTER_LIMITS.files, LETTER_LIMITS.mailFiles) + 2),
  audience: z.array(z.uuid()).optional(),
});
export type LetterReceivedPayload = z.infer<typeof letterReceivedPayloadSchema>;

export const letterRegisteredPayloadSchema = z.object({
  letterId: z.uuid(),
  typeId: z.uuid(),
  direction: letterDirectionSchema,
  regNumber: z.string().min(1),
  registeredAt: z.iso.datetime(),
  counterpartyId: z.uuid().nullable(),
  signerId: z.uuid().nullable(),
  /** У входящего — руководитель-адресат; у исходящего — null (#464). */
  addresseeId: z.uuid().nullable(),
  registrarId: z.uuid(),
  projectId: z.uuid().nullable(),
  /** Родительское входящее и его расписавший (для уведомления об ответе, #464). */
  replyToLetterId: z.uuid().nullable().optional(),
  replyToResolverId: z.uuid().nullable().optional(),
  /** Вложения карточки письма для точечной актуализации проекции хранилища (#1709). */
  fileIds: z.array(z.uuid()).optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterRegisteredPayload = z.infer<typeof letterRegisteredPayloadSchema>;

/** Смена стадии (как `task.stage_changed`, #380): `recordId` — запись
 *  журнала переходов; причина и её подпись — для блока чата. */
export const letterStageChangedPayloadSchema = z.object({
  letterId: z.uuid(),
  fromStageId: z.uuid(),
  toStageId: z.uuid(),
  /** Системный код целевой стадии (например, `on_registration`, #464). */
  toStageCode: z.string().nullable().optional(),
  toStageName: z.string().min(1),
  fromState: taskSystemStateSchema,
  toState: taskSystemStateSchema,
  toStageOutcome: stageOutcomeSchema.nullable(),
  transitionId: z.uuid().nullable(),
  cause: z.enum(['transition', 'migration']),
  recordId: z.uuid().optional(),
  transitionName: z.string().optional(),
  fromStageName: z.string().optional(),
  comment: z.string().optional(),
  commentLabel: z.string().optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterStageChangedPayload = z.infer<typeof letterStageChangedPayloadSchema>;

export const letterClosedUnregisteredPayloadSchema = z.object({
  letterId: z.uuid(),
  audience: z.array(z.uuid()).optional(),
});
export type LetterClosedUnregisteredPayload = z.infer<typeof letterClosedUnregisteredPayloadSchema>;

/** Правка данных (Р11): изменения — ключи и id (подписи гидрирует история
 *  через порты); `counterpartyId`/`signerId` — новые значения для проекции
 *  использования контрагента и контакта (CRM). */
export const letterUpdatedPayloadSchema = z.object({
  letterId: z.uuid(),
  changes: z
    .array(
      z.object({
        field: z.string().min(1).max(64),
        from: z.unknown(),
        to: z.unknown(),
      }),
    )
    .min(1)
    .max(LETTER_LIMITS.changes),
  counterpartyId: z.uuid().optional(),
  signerId: z.uuid().nullable().optional(),
  /** Признак, что письмо уже зарегистрировано (для корректного обновления проекций при правке исходящего). */
  registered: z.boolean().optional(),
  /** Новое значение флага «Конфиденциально» (при включении подписчики снимают
   *  производные данные at rest, при явном снятии `true → false` — возвращают в OCR). */
  confidential: z.boolean().optional(),
  /** Файлы письма при включении (`confidential: true`, удаление кэша текста at rest по ADR-0050)
   *  и при явном снятии (`confidential: true → false`, авто-восстановление OCR, #1275). Лимит —
   *  все штатные записи почтового письма: вложения + тело + исходник + PDF-копия тела. */
  fileIds: z
    .array(z.uuid())
    .max(Math.max(LETTER_LIMITS.files, LETTER_LIMITS.mailFiles) + 3)
    .optional(),
  /** Запись выполнена фоновым пересчётом формулы (игнорируется правилами с `onAutomation: false`). */
  formulaWrite: z.boolean().optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterUpdatedPayload = z.infer<typeof letterUpdatedPayloadSchema>;

export const letterParticipantsChangedPayloadSchema = z.object({
  letterId: z.uuid(),
  added: z.array(z.uuid()),
  removed: z.array(z.uuid()),
  /** Роль изменённых участников (#440): отличает ручное приглашение от авто-ролей (`task`, `round`). */
  role: z.enum(['participant', 'observer', 'task', 'round']).optional(),
  /** Снимок рег. номера и темы для превью уведомления без чтения таблиц писем (I3). */
  regNumber: z.string().nullable().optional(),
  subject: z.string().nullable().optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterParticipantsChangedPayload = z.infer<
  typeof letterParticipantsChangedPayloadSchema
>;

/** Связь писем (#461, Р6): вид, вторая сторона и действие; подробности
 *  (номера, темы) читаются GET /letters/:id/tree. */
export const letterRelationsChangedPayloadSchema = z.object({
  letterId: z.uuid(),
  relatedLetterId: z.uuid(),
  kind: letterRelationKindSchema,
  action: letterRelationActionSchema,
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterRelationsChangedPayload = z.infer<typeof letterRelationsChangedPayloadSchema>;

/** Общая часть событий сбора отметок письма (#463): письмо, номер и адресаты
 *  (круг письма: участники и роли — как `audience` у `task.press_*`). */
export const letterPressEventBaseSchema = z.object({
  letterId: z.uuid(),
  /** Регистрационный номер; null — письмо ещё не зарегистрировано. */
  regNumber: z.string().nullable(),
  audience: z.array(z.uuid()),
});
export type LetterPressEventBase = z.infer<typeof letterPressEventBaseSchema>;

/** Прогресс раунда (#463): карточке достаточно перечитать деталь — значения
 *  отметок не патчатся (payload минимальный). */
export const letterPressUpdatedPayloadSchema = letterPressEventBaseSchema.extend({
  fields: z.array(z.string().min(1)),
});
export type LetterPressUpdatedPayload = z.infer<typeof letterPressUpdatedPayloadSchema>;

/** Сдача отметки (#463): компактный блок в чате малых раундов; текст результата
 *  обрезан до 500 — блок не заменяет окно и аналитику. */
export const letterPressSubmittedPayloadSchema = letterPressEventBaseSchema.extend({
  subject: z.string().nullable(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  result: z.object({
    text: z.string().max(500),
    fileCount: z.number().int().min(0),
    minutes: z.number().int().min(0).nullable(),
  }),
  pressed: z.number().int().min(0),
  total: z.number().int().min(0),
});
export type LetterPressSubmittedPayload = z.infer<typeof letterPressSubmittedPayloadSchema>;

/** Возврат на доработку (#463): адресаты — возвращённые участники, причина
 *  обязательна; `broadcast` — малый раунд против «Все сотрудники». */
export const letterPressReturnedPayloadSchema = letterPressEventBaseSchema.extend({
  subject: z.string().nullable(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  userIds: z.array(z.uuid()).min(1).max(500),
  reason: z.string().trim().min(1).max(500),
});
export type LetterPressReturnedPayload = z.infer<typeof letterPressReturnedPayloadSchema>;

/** Кворум собран, но кнопка не прошла проверки (#463, В1): причины получает
 *  расписавший — он нажимает сам, повторного сбора нет. */
export const letterPressCompletionBlockedPayloadSchema = letterPressEventBaseSchema.extend({
  subject: z.string().nullable(),
  transitionName: z.string().min(1).max(32),
  reasons: z.array(z.string().max(200)).max(20),
});
export type LetterPressCompletionBlockedPayload = z.infer<
  typeof letterPressCompletionBlockedPayloadSchema
>;

/** Старт сбора (#463). `broadcast` — источник «Все сотрудники»: персональные
 *  уведомления не рассылаются (анти-спам), запрос виден в карточке. */
export const letterPressStartedPayloadSchema = letterPressEventBaseSchema.extend({
  subject: z.string().nullable(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  participantIds: z.array(z.uuid()).min(1).max(500),
});
export type LetterPressStartedPayload = z.infer<typeof letterPressStartedPayloadSchema>;

export const letterDeletedPayloadSchema = z.object({
  letterId: z.uuid(),
  /** Файлы удалённого письма: подписчики чистят производные данные
   *  (кэш текста вложений, ADR-0050). Лимит — все штатные записи письма,
   *  включая PDF-копию тела (создаётся после приёма). */
  fileIds: z
    .array(z.uuid())
    .max(Math.max(LETTER_LIMITS.files, LETTER_LIMITS.mailFiles) + 3)
    .optional(),
  audience: z.array(z.uuid()).optional(),
});
export type LetterDeletedPayload = z.infer<typeof letterDeletedPayloadSchema>;

/** Ящик не читается: аккумулятор циклов дошёл до порога (#56, Р4/В4).
 *  `sourceId`/`sourceCode` — строка mail_sources ('chancery'), error —
 *  человекочитаемая причина последней неудачи. */
export const mailSyncFailedPayloadSchema = z.object({
  sourceId: z.uuid(),
  sourceCode: z.string().min(1),
  error: z.string().min(1),
  attempts: z.number().int().min(1),
});
export type MailSyncFailedPayload = z.infer<typeof mailSyncFailedPayloadSchema>;

/** Исходящее не отправлено после всех повторов (SMTP 5xx/лимит, #56, Р7).
 *  `letterId` null — отправка вне карточки письма (транспорт для #464). */
export const letterSendFailedPayloadSchema = z.object({
  letterId: z.uuid().nullable(),
  error: z.string().min(1),
  audience: z.array(z.uuid()).optional(),
});
export type LetterSendFailedPayload = z.infer<typeof letterSendFailedPayloadSchema>;

/** Исходящее отправлено по почте или иным способом (#464). */
export const letterSentPayloadSchema = z.object({
  letterId: z.uuid(),
  regNumber: z.string().nullable(),
  sentAt: z.iso.datetime(),
  sendMethodId: z.uuid().nullable(),
  viaEmail: z.boolean(),
  toEmails: z.array(z.string()).optional(),
  messageId: z.string().nullable().optional(),
  /** Автор исходящего для уведомления об отправке (#464). */
  authorId: z.uuid().nullable().optional(),
  audience: z.array(z.uuid()).optional(),
  realtimeBroadcast: z.boolean().optional(),
});
export type LetterSentPayload = z.infer<typeof letterSentPayloadSchema>;

/** Вложение загружено в существующее письмо (запуск PDF-производной, #464). */
export const letterAttachmentUploadedPayloadSchema = z.object({
  letterId: z.uuid(),
  role: z.enum(['main', 'attachment', 'signed_scan']).optional(),
  fileIds: z.array(z.uuid()).min(1).max(LETTER_LIMITS.files),
  audience: z.array(z.uuid()).optional(),
});
export type LetterAttachmentUploadedPayload = z.infer<typeof letterAttachmentUploadedPayloadSchema>;

/** Изменение держателей «требует моего действия» (#465): адресное событие для
 *  обновления счётчика на значке «Корреспонденция» и журналов без утечек. */
export const letterHoldersChangedPayloadSchema = z.object({
  letterId: z.uuid(),
  audience: z.array(z.uuid()),
});
export type LetterHoldersChangedPayload = z.infer<typeof letterHoldersChangedPayloadSchema>;
