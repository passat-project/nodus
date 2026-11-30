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
  createdAt: z.iso.datetime(),
});
export type TimeEntry = z.infer<typeof timeEntrySchema>;

export const timeEntryCreateBodySchema = z.object({
  /** До суток одной записью. */
  minutes: z.number().int().min(1).max(1440),
  date: workDateSchema,
  comment: z.string().trim().max(500).optional(),
});
export type TimeEntryCreateBody = z.infer<typeof timeEntryCreateBodySchema>;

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
});
export type RunningTimer = z.infer<typeof runningTimerSchema>;
