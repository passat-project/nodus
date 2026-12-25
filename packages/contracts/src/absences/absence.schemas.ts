import { z } from 'zod';

import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { paginatedSchema } from '../pagination/paginated.schema.js';
import {
  ABSENCE_MAX_DAYS,
  ABSENCE_TYPES,
  ABSENCE_WINDOW_MAX_DAYS,
  absenceDayCount,
  absenceStatusSchema,
  absenceTypeSchema,
  absenceWritableStatusSchema,
  type AbsenceStatus,
  type AbsenceType,
} from './absence-types.js';

/** Время суток `HH:MM` (24 часа). */
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time');

/** Наибольшая длина комментария к отсутствию. */
export const ABSENCE_COMMENT_MAX = 500;

/**
 * Отсутствие сотрудника (#1097): период календарных дней с причиной.
 * `endDate = null` — открытый период (болезнь без даты выхода).
 * `comment` отдаётся только самому сотруднику и тем, кто ведёт его
 * отсутствия; остальным — `null`. `type` закрытой причины постороннему
 * приходит как `other` (`publicAbsenceType`). `canEdit` считает сервер (I8).
 */
export const absenceSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  type: absenceTypeSchema,
  status: absenceStatusSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  /** Время начала и конца (HH:MM) — только для однодневного отсутствия;
   *  `null` у обоих — весь день. */
  startTime: timeSchema.nullable(),
  endTime: timeSchema.nullable(),
  comment: z.string().nullable(),
  /** Кто замещает на время отсутствия (подсказка коллегам; переадресация — #442). */
  substitute: userRefSchema.nullable(),
  createdBy: userRefSchema.nullable(),
  /** Причина отказа кадровика (#1485): отдаётся только при `canSeeAbsenceDetails`. */
  decisionComment: z.string().nullable().default(null),
  /** Кто одобрил или отклонил запись (#1485): отдаётся только при `canSeeAbsenceDetails`. */
  decidedBy: userRefSchema.nullable().default(null),
  /** Когда принято решение (#1485): отдаётся только при `canSeeAbsenceDetails`. */
  decidedAt: z.iso.datetime().nullable().default(null),
  canEdit: z.boolean(),
  /** Может ли текущий зритель одобрить или отклонить эту `planned`-заявку (#1485). */
  canApprove: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Absence = z.infer<typeof absenceSchema>;

/** Ответ графика: срез окна целиком, `nextCursor` всегда `null` (ADR-0057). */
export const absenceListSchema = paginatedSchema(absenceSchema);
export type AbsenceList = z.infer<typeof absenceListSchema>;

/** Причина отказа по форме периода или времени (`ABSENCE_PERIOD_INVALID.details.reason`). */
export const absencePeriodIssueSchema = z.enum([
  'end_before_start',
  'open_end_not_allowed',
  'too_long',
  'status_not_allowed',
  'time_pair',
  'time_range',
  'time_multi_day',
]);
export type AbsencePeriodIssue = z.infer<typeof absencePeriodIssueSchema>;

/**
 * Правила формы периода — одна функция для веба, моков и сервера (#1097, #1485):
 * конец не раньше начала; без даты окончания — только причины с открытым периодом
 * (больничный, включая `planned`-заявку); не длиннее `ABSENCE_MAX_DAYS`; статус
 * `planned` разрешён для всех причин кроме закрытых («Прогул» всегда `confirmed`),
 * а `rejected` через формы создания/правки не задаётся.
 */
export function checkAbsencePeriod(period: {
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  endDate: string | null;
}): AbsencePeriodIssue | null {
  const meta = ABSENCE_TYPES[period.type];
  if (period.status === 'rejected') return 'status_not_allowed';
  if (period.status === 'planned' && meta.restricted) return 'status_not_allowed';
  if (period.endDate === null) {
    if (!meta.openEnded) return 'open_end_not_allowed';
    return null;
  }
  if (period.endDate < period.startDate) return 'end_before_start';
  if (absenceDayCount(period.startDate, period.endDate) > ABSENCE_MAX_DAYS) return 'too_long';
  return null;
}

/**
 * Правила частичного дня: время задаётся только для ОДНОГО дня (отсутствие
 * «сегодня с 15:00 до 17:00»), обе границы вместе и конец позже начала.
 * Для открытого периода (`endDate = null`) и многодневного — запрещено.
 * Весь день — `null` у обоих. Возвращает причину отказа или `null`.
 */
export function checkAbsenceTime(period: {
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
}): 'time_pair' | 'time_range' | 'time_multi_day' | null {
  if (!period.startTime && !period.endTime) return null;
  if (!period.startTime || !period.endTime) return 'time_pair';
  if (period.endDate !== period.startDate) return 'time_multi_day';
  return period.endTime > period.startTime ? null : 'time_range';
}

/** Окно графика: обе границы включительно, не шире `ABSENCE_WINDOW_MAX_DAYS`. */
export const listAbsencesQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    /** Только отсутствия одного сотрудника (карточка, окно пересечений). */
    userId: z.uuid().optional(),
    /** Включить отсутствия уволенных сотрудников для аналитики (#1873). */
    includeDeactivated: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((v) => v === true || v === 'true')
      .optional(),
    /** Универсальное дерево условий фильтрации и/или сохранённый фильтр (#1319). */
    filterTree: filterTreeQueryParam.optional(),
    viewId: z.uuid().optional(),
  })
  .refine((query) => query.from <= query.to, { path: ['to'], message: 'to is before from' })
  .refine((query) => absenceDayCount(query.from, query.to) <= ABSENCE_WINDOW_MAX_DAYS, {
    path: ['to'],
    message: `window is wider than ${ABSENCE_WINDOW_MAX_DAYS} days`,
  });
export type ListAbsencesQuery = z.infer<typeof listAbsencesQuerySchema>;

const commentInputSchema = z.string().trim().max(ABSENCE_COMMENT_MAX);

/**
 * Что сделать с трудовым отпуском, на который лёг больничный (ст. 171 ТК РБ):
 * `extend` — продлить отпуск на дни болезни, `cut` — закончить отпуск накануне
 * болезни (остаток переносится отдельной записью), `none` — не трогать.
 */
export const vacationAdjustSchema = z.enum(['none', 'extend', 'cut']);
export type VacationAdjust = z.infer<typeof vacationAdjustSchema>;

/** Создание отсутствия (#1097, #1485). Без `status` сервер выберет `confirmed`
 *  (для кадровика/админа) или `planned` (для сотрудника/руководителя). */
export const createAbsenceBodySchema = z
  .object({
    userId: z.uuid(),
    type: absenceTypeSchema,
    status: absenceWritableStatusSchema.optional(),
    startDate: z.iso.date(),
    endDate: z.iso.date().nullable(),
    startTime: timeSchema.nullable().optional(),
    endTime: timeSchema.nullable().optional(),
    comment: commentInputSchema.nullable().optional(),
    substituteId: z.uuid().nullable().optional(),
    vacationAdjust: vacationAdjustSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const defaultStatus = ABSENCE_TYPES[body.type].restricted ? 'confirmed' : 'planned';
    const issue = checkAbsencePeriod({ ...body, status: body.status ?? defaultStatus });
    if (issue) ctx.addIssue({ code: 'custom', path: ['endDate'], message: issue });
    const timeIssue = checkAbsenceTime({
      startDate: body.startDate,
      endDate: body.endDate,
      startTime: body.startTime ?? null,
      endTime: body.endTime ?? null,
    });
    if (timeIssue) ctx.addIssue({ code: 'custom', path: ['startTime'], message: timeIssue });
    if (body.vacationAdjust && body.vacationAdjust !== 'none') {
      if (body.type !== 'sick') {
        ctx.addIssue({ code: 'custom', path: ['vacationAdjust'], message: 'sick_only' });
      } else if (body.vacationAdjust === 'extend' && body.endDate === null) {
        ctx.addIssue({ code: 'custom', path: ['vacationAdjust'], message: 'end_required' });
      }
    }
  });
export type CreateAbsenceBody = z.infer<typeof createAbsenceBodySchema>;

/**
 * Правка отсутствия: только присланные поля (значений по умолчанию нет —
 * страж `update-schemas.guard.test.ts`). Сотрудник записи не меняется.
 * Перевод в `rejected` запрещён (`absenceWritableStatusSchema`); форму
 * итогового периода сверяет сервер (`checkAbsencePeriod`).
 */
export const updateAbsenceBodySchema = z
  .object({
    type: absenceTypeSchema.optional(),
    status: absenceWritableStatusSchema.optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().nullable().optional(),
    startTime: timeSchema.nullable().optional(),
    endTime: timeSchema.nullable().optional(),
    comment: commentInputSchema.nullable().optional(),
    substituteId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'empty patch' });
export type UpdateAbsenceBody = z.infer<typeof updateAbsenceBodySchema>;

/**
 * Ответ создания: сама запись (с `id` на верхнем уровне — по нему пишется
 * аудит) и отпуска, сдвинутые вместе с ней (`vacationAdjust`).
 */
export const createAbsenceResultSchema = absenceSchema.extend({
  adjusted: z.array(absenceSchema),
});
export type CreateAbsenceResult = z.infer<typeof createAbsenceResultSchema>;

/**
 * Чьи отсутствия ведёт текущий сотрудник — по этому интерфейс решает, где
 * доступно добавление (своё отсутствие сотрудник добавляет всегда). Истина
 * остаётся на сервере: мутация проверяет право заново (I8).
 */
export const absenceManageScopeSchema = z.object({
  /** Ведёт отсутствия всех сотрудников (отдел кадров / администратор). */
  all: z.boolean(),
  /** Подчинённые по оргструктуре, чьи отсутствия он ведёт как руководитель. */
  subordinateIds: z.array(z.uuid()),
  /** Имеет право согласовывать и подтверждать заявки в своей области (`absence.approve`, #1485). */
  canApprove: z.boolean().default(false),
});
export type AbsenceManageScope = z.infer<typeof absenceManageScopeSchema>;

/** `active` — отсутствует сегодня; `upcoming` — уйдёт в ближайшие дни. */
export const absenceStateSchema = z.enum(['active', 'upcoming']);
export type AbsenceState = z.infer<typeof absenceStateSchema>;

/**
 * Статус сотрудника для значков и подсказок по всему порталу: не больше одной
 * строки на сотрудника — действующее отсутствие (главное по приоритету
 * причины) либо ближайшее предстоящее.
 */
export const currentAbsenceSchema = z.object({
  userId: z.uuid(),
  absenceId: z.uuid(),
  type: absenceTypeSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  /** Время частичного дня (HH:MM) — `null` у обоих, если отсутствие на весь день. */
  startTime: timeSchema.nullable(),
  endTime: timeSchema.nullable(),
  state: absenceStateSchema,
  substitute: userRefSchema.nullable(),
});
export type CurrentAbsence = z.infer<typeof currentAbsenceSchema>;

export const currentAbsencesSchema = z.object({
  /** «Сегодня» по часовому поясу компании — от него посчитаны состояния. */
  today: z.iso.date(),
  items: z.array(currentAbsenceSchema),
});
export type CurrentAbsences = z.infer<typeof currentAbsencesSchema>;

/** Что менялось в записи: снимок публичных полей «до» и «после».
 *  Старые снимки до добавления времени не содержали ключей `startTime`/`endTime`,
 *  поэтому подставляем `null` через `.default(null)` (совместимо с OpenAPI JSON Schema). */
export const absenceHistorySnapshotSchema = z.object({
  type: absenceTypeSchema,
  status: absenceStatusSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  startTime: timeSchema.nullable().default(null),
  endTime: timeSchema.nullable().default(null),
  decisionComment: z.string().nullable().default(null),
});
export type AbsenceHistorySnapshot = z.infer<typeof absenceHistorySnapshotSchema>;

export const absenceHistoryActionSchema = z.enum([
  'create',
  'update',
  'delete',
  'approve',
  'reject',
]);
export type AbsenceHistoryAction = z.infer<typeof absenceHistoryActionSchema>;

/** Запись истории отсутствий (#1097): кто, когда, с кем и что сделал. */
export const absenceHistoryEntrySchema = z.object({
  id: z.uuid(),
  absenceId: z.uuid(),
  action: absenceHistoryActionSchema,
  actor: userRefSchema.nullable(),
  employee: userRefSchema.nullable(),
  createdAt: z.iso.datetime(),
  before: absenceHistorySnapshotSchema.nullable(),
  after: absenceHistorySnapshotSchema.nullable(),
  /** Что ещё менялось, кроме снимка: комментарий, заместитель. */
  otherChanges: z.array(z.enum(['comment', 'substitute'])),
});
export type AbsenceHistoryEntry = z.infer<typeof absenceHistoryEntrySchema>;

/** Запрос журнала истории: границы по порядку, окно не шире `ABSENCE_WINDOW_MAX_DAYS`. */
export const absenceHistoryQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    userId: z.uuid().optional(),
    action: absenceHistoryActionSchema.optional(),
  })
  .refine((query) => query.from <= query.to, { path: ['to'], message: 'to is before from' })
  .refine((query) => absenceDayCount(query.from, query.to) <= ABSENCE_WINDOW_MAX_DAYS, {
    path: ['to'],
    message: `window is wider than ${ABSENCE_WINDOW_MAX_DAYS} days`,
  });
export type AbsenceHistoryQuery = z.infer<typeof absenceHistoryQuerySchema>;
