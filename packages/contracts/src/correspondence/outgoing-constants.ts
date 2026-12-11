import { z } from 'zod';

import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';
import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import { LETTER_LIMITS } from './letter-registration.schemas.js';

/**
 * Константы и схемы исходящих писем (#464) и счётчиков корреспонденции (#465).
 * Детерминированные UUID системных атрибутов совпадают с миграцией
 * `20261208100000_outgoing_letters`: сид, тесты, каталог маршрутов и веб
 * ссылаются на них без хардкода имён.
 */

export const OUTGOING_FIELD_IDS = {
  /** Глобальное значение компании (`is_company = true`, `type = 'users'`):
   *  «Подписанты исходящих» — подставляется по умолчанию в окна исходящего. */
  companySigners: '00000000-0000-5000-a000-000000004641',
  /** Атрибут типа «Исходящее письмо» (`type = 'users'`): согласующие. */
  approvers: '00000000-0000-5000-a000-000000004642',
  /** Атрибут типа «Исходящее письмо» (`type = 'users'`): подписанты. */
  signers: '00000000-0000-5000-a000-000000004643',
} as const;

/** Системный справочник способов отправки исходящих (I15). */
export const DELIVERY_METHOD_DICTIONARY_CODE = 'delivery-method';
/** Код элемента «Электронная почта» в справочнике `delivery-method`. */
export const DELIVERY_METHOD_EMAIL_CODE = 'email';

/** Способ подписи исходящего: бумажная подпись или ЭЦП (#466). */
export const letterSignMethodSchema = z.enum(['paper', 'esign']);
export type LetterSignMethod = z.infer<typeof letterSignMethodSchema>;

/** Адресаты электронной отправки, сохраняемые в карточке письма. */
export const letterSentEmailsSchema = z.object({
  to: z.array(z.email()).min(1).max(20),
  cc: z.array(z.email()).max(20).optional(),
});
export type LetterSentEmails = z.infer<typeof letterSentEmailsSchema>;

/** `POST /letters/outgoing` (#464): создание черновика исходящего письма
 *  (в т.ч. «Ответить» на входящее с `replyToLetterId`). Сервер проверяет
 *  опубликованную форму создания типа (обязательность, скрытые пресеты) и
 *  привязку типа письма к типу проекта (#665). */
export const createOutgoingLetterBodySchema = z
  .object({
    typeId: z.uuid().optional(),
    subject: z.string().trim().min(1).max(LETTER_LIMITS.subject).optional(),
    counterpartyId: z.uuid().nullable().optional(),
    /** Контакт корреспондента (адресат у получателя). */
    signerId: z.uuid().nullable().optional(),
    projectId: z.uuid().nullable().optional(),
    /** Входящее письмо, на которое отвечаем (связь `reply_to`). */
    replyToLetterId: z.uuid().optional(),
    confidential: z.boolean().optional(),
    customFields: customFieldValuesInputSchema.optional(),
  })
  .strict();
export type CreateOutgoingLetterBody = z.infer<typeof createOutgoingLetterBodySchema>;

/** Ввод окна кнопки «Отправить по почте» (#464): кому, копия, тема,
 *  сопроводительный текст и выбранные вложения (`LetterAttachment.id`). */
export const letterDeliveryMailInputSchema = z
  .object({
    to: z.array(z.email()).min(1).max(20),
    cc: z.array(z.email()).max(20).optional(),
    subject: z.string().trim().min(1).max(LETTER_LIMITS.subject),
    body: z.string().trim().min(1).max(10_000),
    attachmentIds: z.array(z.uuid()).max(LETTER_LIMITS.files).default([]),
  })
  .strict();
export type LetterDeliveryMailInput = z.infer<typeof letterDeliveryMailInputSchema>;

/** Ввод окна кнопки «Отправлено иначе» (#464): способ отправки из
 *  справочника `delivery-method`, дата и необязательное примечание. */
export const letterDeliveryOtherInputSchema = z
  .object({
    sendMethodId: z.uuid(),
    sentAt: z.iso.date(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
export type LetterDeliveryOtherInput = z.infer<typeof letterDeliveryOtherInputSchema>;

/** Ввод окна подтверждения бумажной подписи («Подписано на бумаге»
 *  канцелярией или «Подписать» → «На бумаге» подписантом, #464). */
export const letterConfirmActorInputSchema = z
  .object({
    actorUserId: z.uuid().optional(),
    method: letterSignMethodSchema.default('paper'),
  })
  .strict();
export type LetterConfirmActorInput = z.infer<typeof letterConfirmActorInputSchema>;

/** `GET /letters/counters` (#465, #1416): единый источник счётчиков раздела
 *  «Корреспонденция» — значок левой рейки и вкладки «Новые / Входящие / Исходящие». */
export const letterCountersSchema = z.object({
  /** Всего писем, требующих моего действия. */
  actionRequired: z.number().int().min(0),
  /** Новые незарегистрированные входящие (только у канцелярии, иначе 0). */
  newIncoming: z.number().int().min(0),
  /** Входящие, требующие моего действия. */
  incomingActionRequired: z.number().int().min(0),
  /** Исходящие, требующие моего действия (включая очередь канцелярии). */
  outgoingActionRequired: z.number().int().min(0),
  /** Входящие с истёкшим сроком ответа (для исполнителя и расписавшего). */
  overdue: z.number().int().min(0),
  /** Четырёхуровневый итог раздела «Корреспонденция» для левой рейки. */
  buckets: unreadBucketsSchema,
  /** Бакеты вкладки «Новые» (канцелярия: > 24ч — красный, иначе серый). */
  newBuckets: unreadBucketsSchema,
  /** Бакеты вкладки «Входящие» (срок ответа/шаги/просмотр наблюдателем). */
  incomingBuckets: unreadBucketsSchema,
  /** Бакеты вкладки «Исходящие» (готово к отправке > 24ч/шаги/просмотр). */
  outgoingBuckets: unreadBucketsSchema,
});
export type LetterCounters = z.infer<typeof letterCountersSchema>;

/** Пресеты журналов писем (#465): вычисляются на сервере по всей выборке. */
export const letterListPresetSchema = z.enum([
  'action_required',
  'unanswered',
  'awaiting_my_close',
  'mine',
  'overdue',
  'confidential',
  'closed_unregistered',
]);
export type LetterListPreset = z.infer<typeof letterListPresetSchema>;

/** Параметры выборки журнала писем для выгрузки CSV (`POST /views/export`, #465). */
export const letterJournalExportParamsSchema = z.object({
  box: z.enum(['new', 'incoming', 'outgoing']).optional(),
  preset: letterListPresetSchema.optional(),
  search: z.string().trim().min(1).max(LETTER_LIMITS.search).optional(),
  counterpartyId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  portfolioId: z.uuid().optional(),
  stageId: z.uuid().optional(),
  addresseeId: z.uuid().optional(),
  executorId: z.uuid().optional(),
  resolverId: z.uuid().optional(),
  authorId: z.uuid().optional(),
  receiptMethodId: z.uuid().optional(),
  sendMethodId: z.uuid().optional(),
  regDateFrom: z.iso.date().optional(),
  regDateTo: z.iso.date().optional(),
  deadlineFrom: z.iso.date().optional(),
  deadlineTo: z.iso.date().optional(),
  confidential: z.boolean().optional(),
});
export type LetterJournalExportParams = z.infer<typeof letterJournalExportParamsSchema>;
