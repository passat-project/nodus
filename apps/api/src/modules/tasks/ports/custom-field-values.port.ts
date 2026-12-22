import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт значений атрибутов на задачах (#431; ревизия #631 — без областей):
 * колонка `tasks.custom_fields` принадлежит модулю tasks (I3), поэтому
 * «сколько карточек заполнено» считает владелец таблицы. Потребитель — окно
 * последствий удаления атрибута (custom-fields).
 */
export const CUSTOM_FIELD_VALUES_READER: InjectionToken = 'CUSTOM_FIELD_VALUES_READER';

export interface CustomFieldValuesReader {
  /** Число задач с ключом атрибута, включая мягко удалённые: счётчик
   *  равен реальному объёму уборки (cleanup чистит и надгробия). */
  countValues(fieldId: string): Promise<number>;

  /** Число задач с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countMultiValues?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` при сужении `multiple: true → false` (#1748). */
  normalizeSingleValues?(fieldId: string, tx?: TransactionClient): Promise<void>;
}
