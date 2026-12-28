import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { taskRefSchema } from './task.schemas.js';

/**
 * Трудозатраты (I14): ручная запись и таймер. Пишут ответственный и
 * соисполнители; удаляет автор или task.manage_any. Идущий таймер — запись
 * method=timer с endedAt=null, у сотрудника не больше одного (старт нового
 * останавливает старый). spentMinutes задачи денормализуется в той же tx.
 *
 * Пауза таймера (#1049): `startedAt` — начало ТЕКУЩЕГО рабочего сегмента,
 * `accumulatedSeconds` — секунды прошлых сегментов, `pausedAt != null`
 * означает «на паузе» (сегмент не тикает). Полное время открытой записи:
 * accumulated + (paused ? 0 : now − startedAt).
 */
export const timeEntryMethodSchema = z.enum(['manual', 'timer']);
export type TimeEntryMethod = z.infer<typeof timeEntryMethodSchema>;

/** Календарная дата работы, YYYY-MM-DD (день сотрудника, не момент). */
export const workDateSchema = z.iso.date();

export const timeEntrySchema = z.object({
  id: z.uuid(),
  taskId: z.uuid().nullable(),
  user: userRefSchema,
  minutes: z.number().int().min(0),
  date: workDateSchema,
  method: timeEntryMethodSchema,
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
  /** Момент постановки на паузу (#1049); null — таймер тикает или запись ручная. */
  pausedAt: z.iso.datetime().nullable(),
  /** Секунды прошлых рабочих сегментов таймера (#1049); у ручных записей 0. */
  accumulatedSeconds: z.number().int().min(0),
  comment: z.string().nullable(),
  /** Признак того, что запись редактировалась после создания (#1374). */
  edited: z.boolean().default(false),
  createdAt: z.iso.datetime(),
});
export type TimeEntry = z.infer<typeof timeEntrySchema>;

/** Максимальная длина комментария записи времени (#1967). */
export const TIME_ENTRY_COMMENT_MAX = 500;

export const timeEntryCreateBodySchema = z.object({
  /** До суток одной записью. */
  minutes: z.number().int().min(1).max(1440),
  date: workDateSchema,
  comment: z.string().trim().max(TIME_ENTRY_COMMENT_MAX).optional(),
});
export type TimeEntryCreateBody = z.infer<typeof timeEntryCreateBodySchema>;

/** Тело редактирования существующей записи времени (#1374). */
export const timeEntryUpdateBodySchema = z
  .object({
    /** До суток одной записью. */
    minutes: z.number().int().min(1).max(1440).optional(),
    date: workDateSchema.optional(),
    comment: z.string().trim().max(TIME_ENTRY_COMMENT_MAX).nullable().optional(),
  })
  .refine(
    (value) =>
      value.minutes !== undefined || value.date !== undefined || value.comment !== undefined,
    { message: 'At least one field must be provided' },
  );
export type TimeEntryUpdateBody = z.infer<typeof timeEntryUpdateBodySchema>;

/** Вид события в журнале истории изменений времени (#1374). */
export const timeEntryHistoryKindSchema = z.enum(['created', 'updated', 'deleted']);
export type TimeEntryHistoryKind = z.infer<typeof timeEntryHistoryKindSchema>;

/** Дифф изменённых полей записи времени (#1374). */
export const timeEntryChangesSchema = z.object({
  minutes: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).optional(),
  date: z.object({ from: workDateSchema, to: workDateSchema }).optional(),
  comment: z.object({ from: z.string().nullable(), to: z.string().nullable() }).optional(),
});
export type TimeEntryChanges = z.infer<typeof timeEntryChangesSchema>;

/** Строка журнала истории изменений времени по задаче (#1374). */
export const timeEntryHistoryItemSchema = z.object({
  id: z.uuid(),
  entryId: z.uuid(),
  kind: timeEntryHistoryKindSchema,
  actor: userRefSchema.nullable(),
  /** Автор самой записи времени (нужно, когда запись правил или удалял админ). */
  entryAuthor: userRefSchema.nullable(),
  minutes: z.number().int().min(0).nullable(),
  date: workDateSchema.nullable(),
  method: timeEntryMethodSchema.nullable(),
  comment: z.string().nullable(),
  changes: timeEntryChangesSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type TimeEntryHistoryItem = z.infer<typeof timeEntryHistoryItemSchema>;

/** Фильтр журнала истории времени (по всей задаче или по конкретной записи, #1374). */
export const timeEntryHistoryQuerySchema = z.object({
  entryId: z.uuid().optional(),
});
export type TimeEntryHistoryQuery = z.infer<typeof timeEntryHistoryQuerySchema>;

/** Состояние открытого таймера (#1049): тикает или на паузе. */
export const runningTimerStateSchema = z.enum(['running', 'paused']);
export type RunningTimerState = z.infer<typeof runningTimerStateSchema>;

/**
 * Идущий таймер текущего пользователя (null — не идёт). `startedAt` —
 * начало текущего сегмента (у paused-таймера не тикает), `elapsedSeconds`
 * считает сервер на момент ответа: accumulated + floor((now − startedAt)/1000)
 * для running, accumulated для paused (#1049).
 */
export const runningTimerSchema = z.object({
  entryId: z.uuid(),
  task: taskRefSchema,
  startedAt: z.iso.datetime(),
  state: runningTimerStateSchema,
  /** Секунды прошлых рабочих сегментов (без текущего). */
  accumulatedSeconds: z.number().int().min(0),
  pausedAt: z.iso.datetime().nullable(),
  /** Полное учтённое время на момент ответа сервера, секунды. */
  elapsedSeconds: z.number().int().min(0),
  /** Сумма закрытых и ручных списаний сотрудника за сегодня в поясе компании, минуты (#1974). */
  todayClosedMinutes: z.number().int().min(0).optional(),
  /** Запущена ли текущая сессия таймера в сегодняшний рабочий день компании (#1974). */
  startedToday: z.boolean().optional(),
});
export type RunningTimer = z.infer<typeof runningTimerSchema>;
