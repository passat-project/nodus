import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Замок строки письма для чужих модулей (#1109): шаг «для каждой записи»
 * задач лочит письмо-источник, чтобы пара «прочитал происхождения → создал
 * задачу» была атомарной. Задачи не трогают таблицу `letters` напрямую
 * (I3) — замок отдаёт модуль корреспонденции.
 */
export const LETTER_LOCK = Symbol('LETTER_LOCK');

export interface LetterLock {
  /** `SELECT ... FOR UPDATE` строки письма в транзакции вызывающего. */
  lock(tx: TransactionClient, letterId: string): Promise<void>;
}
