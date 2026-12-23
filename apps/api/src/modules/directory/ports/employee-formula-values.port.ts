import type { InjectionToken } from '@nestjs/common';
import type { CustomFieldValues } from '@nodus/contracts';
import type { FormulaValue } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Пакетный read-порт профилей сотрудников для движка формул (#1808 Р4, ADR-0012):
 * загружает системные поля, кастомные `employeeCard`-значения и эффективные роли
 * (прямые ∪ управленческое дерево подразделений) пачкой за 2 запроса без N+1.
 * Таблицы `users`/`roles`/`departments` остаются приватными для `directory` (I3).
 */
export const EMPLOYEE_FORMULA_VALUES: InjectionToken = 'EMPLOYEE_FORMULA_VALUES';

/** Снимок профиля сотрудника в формате, совместимом с `FormulaValuesService` (`values` + `system`). */
export interface EmployeeFormulaRecord {
  id: string;
  /** Значения кастомных атрибутов карточки сотрудника (`users.custom_fields`). */
  values: CustomFieldValues;
  /** Системные поля сущности `employee` (`FORMULA_SYSTEM_FIELDS`, 20 полей). */
  system: Record<string, FormulaValue | undefined>;
}

export interface EmployeeFormulaValues {
  /** Загружает профили указанных сотрудников пачкой (независимо от `UserStatus`, без `passwordHash`). */
  loadProfiles(
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, EmployeeFormulaRecord>>;
}
