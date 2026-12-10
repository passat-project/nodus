import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт модуля «Отсутствия» (ADR-0012, ADR-0057, #38 п.13):
 * даёт другим модулям (проектам — резолверу ролей с источником
 * «присутствующий сотрудник подразделения») сведения о том, кого сейчас нет
 * на рабочем месте, без прямого обращения к таблице `absences` (I3/I6).
 * При выключенном флаге `absences` порт нейтрален (возвращает пустое множество, I10).
 */
export interface AbsencesReader {
  /**
   * Идентификаторы сотрудников, у которых на текущий день компании (`companyDate`)
   * есть оформленное (`status = 'confirmed'`) отсутствие.
   * Если передан `userIds`, выборка ограничивается этими пользователями.
   */
  absentUserIdsNow(
    userIds?: readonly string[],
    tx?: TransactionClient,
    now?: Date,
  ): Promise<Set<string>>;
}

export const ABSENCES_READER: InjectionToken = 'ABSENCES_READER';
