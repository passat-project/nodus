import type { RunningTimer } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../../core/database/transaction-runner.js';

/** Потолок одной записи таймера (забытый на ночь таймер не пишет сутки+). */
export const TIMER_CAP_MINUTES = 1440;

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
): RunningTimer {
  return {
    entryId: entry.id,
    task: entry.task,
    startedAt: entry.startedAt.toISOString(),
    state: entry.pausedAt ? 'paused' : 'running',
    accumulatedSeconds: entry.accumulatedSeconds,
    pausedAt: entry.pausedAt?.toISOString() ?? null,
    elapsedSeconds: elapsedSecondsOf(entry, now),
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

/** Минуты закрываемой записи таймера (#1049): честное округление полных
 *  секунд, потолок суток. */
export function timerMinutesOf(
  entry: { startedAt: Date; pausedAt: Date | null; accumulatedSeconds: number },
  now: Date,
): number {
  return Math.min(TIMER_CAP_MINUTES, Math.round(elapsedSecondsOf(entry, now) / 60));
}
