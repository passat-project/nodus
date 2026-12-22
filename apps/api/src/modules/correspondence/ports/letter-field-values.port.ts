import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт значений атрибутов писем (#575; ревизия #631 — без областей):
 * колонка `letters.custom_fields` принадлежит модулю correspondence (I3),
 * «сколько писем заполнено» считает владелец таблицы. Потребитель — окно
 * последствий удаления атрибута (custom-fields).
 */
export const LETTER_FIELD_VALUES_READER: InjectionToken = 'LETTER_FIELD_VALUES_READER';

export interface LetterFieldValuesReader {
  /** Число писем с ключом атрибута, включая мягко удалённые: счётчик
   *  равен реальному объёму уборки (cleanup чистит и надгробия). */
  countValues(fieldId: string): Promise<number>;

  /** Число писем с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countMultiValues?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` при сужении `multiple: true → false` (#1748). */
  normalizeSingleValues?(fieldId: string, tx?: TransactionClient): Promise<void>;
}
