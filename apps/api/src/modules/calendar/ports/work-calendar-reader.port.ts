import type { WorkCalendarDay, WorkCalendarMap } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Токен DI для межмодульного read-порта производственного календаря компании (#2061, I3). */
export const WORK_CALENDAR_READER = Symbol('WORK_CALENDAR_READER');

/**
 * Снимок производственного календаря компании для O(1)-проверки любой даты
 * без дополнительных SQL-запросов (используется формулами и движком процессов).
 */
export interface WorkCalendarSnapshot {
  /** Ежегодные праздники: ключ `MM-DD` -> запись с опорным годом 2000. */
  recurringByMmDd: ReadonlyMap<string, WorkCalendarDay>;
  /** Исключения конкретных лет: ключ `YYYY-MM-DD` -> запись. */
  specificByDate: WorkCalendarMap;
}

/** Проверяет, является ли дата `YYYY-MM-DD` выходным/праздничным днём по снимку календаря. */
export function isSnapshotDayOff(isoDate: string, snapshot: WorkCalendarSnapshot): boolean {
  const specific = snapshot.specificByDate.get(isoDate);
  if (specific) return specific.kind === 'holiday';
  const mmdd = isoDate.slice(5, 10);
  const recurring = snapshot.recurringByMmDd.get(mmdd);
  if (recurring) return recurring.kind === 'holiday';
  const weekday = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/** Межмодульный read-порт производственного календаря компании (ADR-0012, I3). */
export interface WorkCalendarReader {
  /** Возвращает полный снимок исключений компании (ежегодные + конкретные годы). */
  snapshot(tx?: TransactionClient): Promise<WorkCalendarSnapshot>;
}
