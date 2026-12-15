import { z } from 'zod';

import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { cursorQuerySchema, paginatedSchema } from '../pagination/paginated.schema.js';
import { absenceStatusSchema, plannableAbsenceTypeSchema } from './absence-types.js';
import { absenceUrgencySchema } from './absence-urgency.js';
import { ABSENCE_COMMENT_MAX, absenceSchema, vacationAdjustSchema } from './absence.schemas.js';

/** Вкладка единого окна «Заявки на отсутствия» (#1485). */
export const absenceRequestsTabSchema = z.enum(['inbox', 'mine']);
export type AbsenceRequestsTab = z.infer<typeof absenceRequestsTabSchema>;

/** Диапазон дат в фильтре окна «Заявки» (#1485). */
export const absenceRequestsRangeSchema = z.enum(['urgent', 'week', 'month', 'all']);
export type AbsenceRequestsRange = z.infer<typeof absenceRequestsRangeSchema>;

/** Фильтр статуса в окне «Заявки» (#1485): `active` — активные заявки (для «Моих»: ожидающие, непрочитанные решения и актуальные отказы). */
export const absenceRequestsStatusFilterSchema = z.enum([
  'active',
  'planned',
  'confirmed',
  'rejected',
  'all',
]);
export type AbsenceRequestsStatusFilter = z.infer<typeof absenceRequestsStatusFilterSchema>;

/** Query-параметры `GET /api/v1/absences/requests` (#1485). */
export const absenceRequestsQuerySchema = cursorQuerySchema.extend({
  tab: absenceRequestsTabSchema.default('mine'),
  range: absenceRequestsRangeSchema.default('all'),
  status: absenceRequestsStatusFilterSchema.default('all'),
  /** ID подразделения или `'no-department'` для сотрудников без отдела (только `inbox`). */
  departmentId: z.union([z.uuid(), z.literal('no-department')]).optional(),
  type: plannableAbsenceTypeSchema.optional(),
  search: z.string().trim().max(120).optional(),
});
export type AbsenceRequestsQuery = z.infer<typeof absenceRequestsQuerySchema>;

/** Оформленный трудовой отпуск, пересекающийся с заявкой на больничный (ст. 171 ТК РБ, #1485). */
export const overlappingVacationRefSchema = z.object({
  id: z.uuid(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  /** Сколько дней отпуска пересекается с больничным. */
  overlapDays: z.number().int().min(1),
  /** Можно ли закончить отпуск накануне больничного (`cut`). */
  canCut: z.boolean(),
});
export type OverlappingVacationRef = z.infer<typeof overlappingVacationRefSchema>;

/** Строка списка заявок в окне «Заявки» (`GET /api/v1/absences/requests`, #1485). */
export const absenceRequestItemSchema = z.object({
  absence: absenceSchema,
  employee: userRefSchema,
  departmentId: z.uuid().nullable(),
  departmentName: z.string().nullable(),
  urgency: absenceUrgencySchema,
  /** Календарных дней до `startDate` (`< 0` — просрочено, `0` — сегодня). */
  daysUntilStart: z.number().int(),
  /** Непрочитано сотрудником в текущем уровне состояния (актуально для вкладки `mine`). */
  unread: z.boolean(),
  /** Сколько других активных коллег того же подразделения отсутствуют в эти даты (`inbox`). */
  departmentOverlapCount: z.number().int().min(0),
  /** Пересекающиеся оформленные отпуска для `sick && planned` (`inbox`, шаг ст. 171 ТК РБ). */
  overlappingVacations: z.array(overlappingVacationRefSchema),
});
export type AbsenceRequestItem = z.infer<typeof absenceRequestItemSchema>;

/** Ответ списка заявок с курсорной пагинацией (`{ items, nextCursor }`). */
export const absenceRequestsResponseSchema = paginatedSchema(absenceRequestItemSchema);
export type AbsenceRequestsResponse = z.infer<typeof absenceRequestsResponseSchema>;

/** Тело `POST /api/v1/absences/:id/approve` (#1485): опциональный сдвиг отпуска по ст. 171 ТК РБ. */
export const approveAbsenceBodySchema = z
  .object({
    vacationAdjust: vacationAdjustSchema.optional(),
  })
  .strict();
export type ApproveAbsenceBody = z.infer<typeof approveAbsenceBodySchema>;

/** Ответ `POST /api/v1/absences/:id/approve` (#1485): одобренная запись и сдвинутые отпуска. */
export const approveAbsenceResultSchema = absenceSchema.extend({
  adjusted: z.array(absenceSchema),
});
export type ApproveAbsenceResult = z.infer<typeof approveAbsenceResultSchema>;

/** Тело `POST /api/v1/absences/:id/reject` (#1485): обязательная непустая причина отказа. */
export const rejectAbsenceBodySchema = z
  .object({
    comment: z.string().trim().min(1).max(ABSENCE_COMMENT_MAX),
  })
  .strict();
export type RejectAbsenceBody = z.infer<typeof rejectAbsenceBodySchema>;

/** Тело `POST /api/v1/absences/requests/seen` (#1485): батч ID видимых строк или «Прочитать все». */
export const markAbsenceRequestsSeenBodySchema = z.union([
  z
    .object({
      ids: z.array(z.uuid()).min(1).max(100),
    })
    .strict(),
  z
    .object({
      all: z.literal(true),
    })
    .strict(),
]);
export type MarkAbsenceRequestsSeenBody = z.infer<typeof markAbsenceRequestsSeenBodySchema>;

/**
 * 4-уровневые счётчики модуля «Отсутствия» (`GET /api/v1/absences/counters`, #1485):
 * - `buckets` — сумма `inbox` + `mine` для левой рейки, вкладки топбара и кнопки «Заявки»;
 * - `inbox` — очередь согласующего (0 без `canApprove`);
 * - `mine` — личные непросмотренные решения и приближающиеся планы сотрудника;
 * - `canApprove` — имеет ли пользователь доступ ко вкладке «Входящие».
 */
export const absenceCountersSchema = z.object({
  buckets: unreadBucketsSchema,
  inbox: unreadBucketsSchema,
  mine: unreadBucketsSchema,
  canApprove: z.boolean(),
});
export type AbsenceCounters = z.infer<typeof absenceCountersSchema>;

/** Справочный реэкспорт статусов для потребителей заявок. */
export { absenceStatusSchema };
