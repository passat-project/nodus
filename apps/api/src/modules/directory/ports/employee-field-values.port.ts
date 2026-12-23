import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';

/**
 * Порт значений кастомных атрибутов сотрудников (#814): модуль
 * custom-fields считает последствия удаления определения и чистит значения,
 * но таблица `users` принадлежит directory (I3) — счётчик и уборка идут
 * только через этот порт. Значения живут JSONB-колонкой
 * `users.custom_fields` (одна строка — один сотрудник, паттерн tasks/letters).
 */
export const EMPLOYEE_FIELD_VALUES_READER: InjectionToken = 'EMPLOYEE_FIELD_VALUES_READER';

export interface EmployeeFieldValuesReader extends FilterTreeEvalCapability {
  /** Сколько карточек сотрудников имеют значение атрибута (все статусы:
   *  уволенные и приглашённые тоже — удаление стирает и их значения). */
  countValues(fieldId: string): Promise<number>;

  /** Сколько карточек сотрудников имеют > 1 значения в массиве атрибута (#1748). */
  countMultiValues?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` при сужении `multiple: true → false` (#1748). */
  normalizeSingleValues?(fieldId: string, tx?: TransactionClient): Promise<void>;
}
