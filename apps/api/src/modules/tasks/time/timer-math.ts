import type { RunningTimer, TimeEntry } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';
import { companyDate } from '../../../core/time/company-time.js';

/** Потолок одной записи таймера (забытый на ночь таймер не пишет сутки+). */
export const TIMER_CAP_MINUTES = 1440;

/** Загружает сводку закрытых минут за сегодня в поясе компании для `RunningTimer` (#1974). */
export async function loadTodayTimerMeta(
  repo: {
    sumClosedMinutesForUserOnDate?: (
      userId: string,
      date: Date,
      tx?: TransactionClient,
    ) => Promise<number>;
  },
  userId: string,
  entryDate: Date | null | undefined,
  now: Date,
  tx?: TransactionClient,
): Promise<{ todayClosedMinutes: number; startedToday: boolean } | undefined> {
  if (typeof repo.sumClosedMinutesForUserOnDate !== 'function') return undefined;
  const todayIso = companyDate(now);
  const todayClosedMinutes = await repo.sumClosedMinutesForUserOnDate(
    userId,
    new Date(`${todayIso}T00:00:00Z`),
    tx,
  );
  const startedToday = entryDate ? entryDate.toISOString().slice(0, 10) === todayIso : true;
  return { todayClosedMinutes, startedToday };
}

/** Выполняет транзакцию с ретраем при deadlock/конфликте сериализации (с fallback для тестовых моков). */
export function runRetryableTx<T>(
  txRunner: Pick<TransactionRunner, 'run'> & Partial<Pick<TransactionRunner, 'runRetryable'>>,
  fn: (tx: TransactionClient) => Promise<T>,
): Promise<T> {
  return typeof txRunner.runRetryable === 'function' ? txRunner.runRetryable(fn) : txRunner.run(fn);
}

/** Собирает DTO открытого таймера на момент ответа (`running` тикает до `now`, `paused` заморожен). */
export function buildRunningTimerDto(
  entry: {
    id: string;
    startedAt: Date;
    pausedAt: Date | null;
    accumulatedSeconds: number;
    task: { id: string; number: number; title: string };
  },
  now: Date = new Date(),
  today?: { todayClosedMinutes: number; startedToday: boolean },
): RunningTimer {
  return {
    entryId: entry.id,
    task: entry.task,
    startedAt: entry.startedAt.toISOString(),
    state: entry.pausedAt ? 'paused' : 'running',
    accumulatedSeconds: entry.accumulatedSeconds,
    pausedAt: entry.pausedAt?.toISOString() ?? null,
    elapsedSeconds: elapsedSecondsOf(entry, now),
    ...(today
      ? {
          todayClosedMinutes: today.todayClosedMinutes,
          startedToday: today.startedToday,
        }
      : {}),
  };
}

/** Идущая запись таймера (ещё не остановлена). */
export function isRunningTimer(entry: { method: string; endedAt: Date | null }): boolean {
  return entry.method === 'timer' && entry.endedAt === null;
}

/** Секунды текущего рабочего сегмента (#1049): floor разницы моментов. */
export function segmentSeconds(startedAt: Date, now: Date): number {
  return Math.floor((now.getTime() - startedAt.getTime()) / 1000);
}

/** Полное учтённое время открытого таймера на момент now (#1049): накопленное
 *  прошлых сегментов + текущий сегмент; на паузе сегмент не тикает. */
export function elapsedSecondsOf(
  entry: { startedAt: Date; pausedAt: Date | null; accumulatedSeconds: number },
  now: Date,
): number {
  if (entry.pausedAt) return entry.accumulatedSeconds;
  return entry.accumulatedSeconds + segmentSeconds(entry.startedAt, now);
}

/** Метаданные удаления записи времени для доменного события `task.time_logged`. */
export function buildDeletedTimeMeta(entry: {
  date?: Date | null;
  comment?: string | null;
  method: string;
  minutes: number;
  userId: string;
}) {
  return {
    deleted: true,
    ...(entry.date ? { date: entry.date.toISOString().slice(0, 10) } : {}),
    comment: entry.comment ?? null,
    method: (entry.method === 'timer' ? 'timer' : 'manual') as 'timer' | 'manual',
    entryMinutes: entry.minutes,
    entryUserId: entry.userId,
  };
}

/** Минимальный срез строки `time_entries` для маппинга в DTO. */
export interface TimeEntryRow {
  id: string;
  taskId: string | null;
  userId: string;
  minutes: number;
  date: Date;
  method: string;
  startedAt: Date | null;
  endedAt: Date | null;
  pausedAt: Date | null;
  accumulatedSeconds: number;
  comment: string | null;
  createdAt: Date;
}

/** Преобразует строки `time_entries` в DTO с разрешёнными ссылками авторов. */
export function mapTimeEntryRowsToDtos(
  rows: readonly TimeEntryRow[],
  refs: ReadonlyMap<string, TimeEntry['user']>,
  editedIds: ReadonlySet<string> = new Set(),
): TimeEntry[] {
  return rows.map((r) => ({
    id: r.id,
    taskId: r.taskId,
    user: refs.get(r.userId) ?? { id: r.userId, displayName: '—', avatarUrl: null },
    minutes: r.minutes,
    date: r.date.toISOString().slice(0, 10),
    method: r.method as TimeEntry['method'],
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
    pausedAt: r.pausedAt?.toISOString() ?? null,
    accumulatedSeconds: r.accumulatedSeconds,
    comment: r.comment,
    edited: editedIds.has(r.id),
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Минуты закрываемой записи таймера (#1049): честное округление полных
 *  секунд, потолок суток. */
export function timerMinutesOf(
  entry: { startedAt: Date; pausedAt: Date | null; accumulatedSeconds: number },
  now: Date,
): number {
  return Math.min(TIMER_CAP_MINUTES, Math.round(elapsedSecondsOf(entry, now) / 60));
}
