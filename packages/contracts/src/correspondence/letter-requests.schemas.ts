import { z } from 'zod';

import { customFieldValuesPatchSchema } from '../custom-fields/custom-field-values.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';
import {
  LIST_VIEW_LIMITS,
  jsonQueryParam,
  listFilterSchema,
  listGroupSchema,
  listSortSchema,
  listTotalSchema,
} from '../lists/list-view.schemas.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { LETTER_LIMITS, letterAttachedRefInputSchema } from './letter-registration.schemas.js';
import {
  letterBoxSchema,
  letterRefSchema,
  letterRelationActionSchema,
  letterRelationKindSchema,
  letterSourceSchema,
} from './letter.schemas.js';
import { letterListPresetSchema } from './outgoing-constants.js';

/**
 * Схемы HTTP-запросов, мутаций и истории корреспонденции (#55, #461, #464, #465).
 * Вынесены из `letter.schemas.ts` для соблюдения инварианта I5 (≤ 300 строк).
 */

/** `GET /letters`: без `box` — зарегистрированные обоих направлений
 *  (палитра, вкладка «Письма» контрагента); `box=new` — только
 *  `correspondence.register` (иначе 403). */
export const listLettersQuerySchema = cursorQuerySchema.extend({
  box: letterBoxSchema.optional(),
  counterpartyId: z.uuid().optional(),
  /** Рамка проекта вкладки-списка (#435): только письма этого проекта. */
  projectId: z.uuid().optional(),
  /** Фильтр по портфелю проектов (#465). */
  portfolioId: z.uuid().optional(),
  search: z.string().trim().min(1).max(LETTER_LIMITS.search).optional(),
  /** Встроенный серверный пресет журнала (#465). */
  preset: letterListPresetSchema.optional(),
  /** Серверные фильтры журнала (#465): применяются ко всей выборке до курсора. */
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
  /** Строковый query-флаг: `z.coerce.boolean()` превращал `'false'` в `true`. */
  confidential: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  /** Расширение списка #435 (как у задач): JSON в query-параметрах. */
  filter: jsonQueryParam(listFilterSchema).optional(),
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
  sort: jsonQueryParam(z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort)).optional(),
  group: jsonQueryParam(listGroupSchema).optional(),
  totals: jsonQueryParam(z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals)).optional(),
});
export type ListLettersQuery = z.infer<typeof listLettersQuerySchema>;

/** Поля multipart `POST /letters` (ручное создание входящего в «Новое»). */
export const createLetterFieldsSchema = z.object({
  typeId: z.uuid(),
  mainIndex: z.coerce
    .number()
    .int()
    .min(0)
    .max(LETTER_LIMITS.files - 1)
    .default(0),
});
export type CreateLetterFields = z.infer<typeof createLetterFieldsSchema>;

/** `PATCH /letters/:id` — правка реквизитов письма канцелярией или автором черновика. */
export const updateLetterBodySchema = z
  .object({
    counterpartyId: z.uuid().optional(),
    signerId: z.uuid().nullable().optional(),
    theirNumber: z.string().trim().min(1).max(LETTER_LIMITS.theirNumber).optional(),
    theirDate: z.iso.date().optional(),
    subject: z.string().trim().min(1).max(LETTER_LIMITS.subject).optional(),
    receiptMethodId: z.uuid().optional(),
    projectId: z.uuid().nullable().optional(),
    /** Адресат: только незарегистрированное письмо. */
    addresseeId: z.uuid().nullable().optional(),
    responseDeadline: z.iso.date().nullable().optional(),
    /** «Конфиденциально» (#461, Р4). */
    confidential: z.boolean().optional(),
    /** Строки «приложенных писем» целиком (#461, Р3). */
    attachedRefs: z.array(letterAttachedRefInputSchema).max(LETTER_LIMITS.attachedRefs).optional(),
    customFields: customFieldValuesPatchSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateLetterBody = z.infer<typeof updateLetterBodySchema>;

/** `POST /letters/:id/relations` (#461): установка или замена связи между письмами. */
export const letterRelationCreateBodySchema = z
  .object({
    relatedLetterId: z.uuid(),
    kind: letterRelationKindSchema,
    replace: z.boolean().optional(),
  })
  .strict();
export type LetterRelationCreateBody = z.infer<typeof letterRelationCreateBodySchema>;

/** `POST /letters/:id/participants` — пригласить коллег в обсуждение (1–20 сотрудников);
 *  `role` по умолчанию `participant`, для приглашения из @упоминания (#440) — `observer`. */
export const addLetterParticipantBodySchema = z
  .object({
    userIds: z.array(z.uuid()).min(1).max(20),
    role: z.enum(['participant', 'observer']).optional(),
  })
  .strict();
export type AddLetterParticipantBody = z.infer<typeof addLetterParticipantBodySchema>;

/** `POST /letters/:id/main-document` — выбор основного документа письма до регистрации. */
export const setLetterMainDocumentBodySchema = z.object({ attachmentId: z.uuid() }).strict();
export type SetLetterMainDocumentBody = z.infer<typeof setLetterMainDocumentBodySchema>;

/** Изменение поля в истории (`letter_updated`). */
export const letterHistoryChangeSchema = z.object({
  field: z.string().min(1).max(64),
  from: z.string().nullable(),
  to: z.string().nullable(),
});
export type LetterHistoryChange = z.infer<typeof letterHistoryChangeSchema>;

const historyEntryBase = {
  id: z.uuid(),
  at: z.iso.datetime(),
  /** Кто сделал; null — система (приём почты). */
  actor: userRefSchema.nullable(),
};

/** Запись истории письма (`GET /letters/:id/history`, event log по агрегату `letter`). */
export const letterHistoryEntrySchema = z.discriminatedUnion('kind', [
  z.object({ ...historyEntryBase, kind: z.literal('received'), source: letterSourceSchema }),
  z.object({ ...historyEntryBase, kind: z.literal('registered'), regNumber: z.string().min(1) }),
  z.object({
    ...historyEntryBase,
    kind: z.literal('updated'),
    changes: z.array(letterHistoryChangeSchema).min(1).max(LETTER_LIMITS.changes),
  }),
  z.object({
    ...historyEntryBase,
    kind: z.literal('stage_changed'),
    transitionName: z.string().min(1),
    fromStageName: z.string().min(1),
    toStageName: z.string().min(1),
    comment: z.string().optional(),
  }),
  z.object({ ...historyEntryBase, kind: z.literal('participant_joined') }),
  /** Нажатие действия без смены статуса (#633). */
  z.object({
    ...historyEntryBase,
    kind: z.literal('action_pressed'),
    actionName: z.string().min(1),
    stageName: z.string().min(1),
    comment: z.string().optional(),
  }),
  /** Связь писем поставлена/снята/заменена (#461). */
  z.object({
    ...historyEntryBase,
    kind: z.literal('relation_changed'),
    action: letterRelationActionSchema,
    relatedLetter: letterRefSchema,
    relationKind: letterRelationKindSchema,
  }),
]);
export type LetterHistoryEntry = z.infer<typeof letterHistoryEntrySchema>;
