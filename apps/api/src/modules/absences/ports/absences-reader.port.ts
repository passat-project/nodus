import type { InjectionToken } from '@nestjs/common';
import type { AbsenceType, AuthUser } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

export interface AbsenceInterval {
  userId: string;
  type: AbsenceType;
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
}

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

  /** Только оформленные периоды, без комментариев, заместителей и закрытых причин. */
  listWindowForUsers(
    userIds: readonly string[],
    fromDate: string,
    toDate: string,
    actor: AuthUser,
    tx?: TransactionClient,
  ): Promise<AbsenceInterval[]>;
}

export const ABSENCES_READER: InjectionToken = 'ABSENCES_READER';
