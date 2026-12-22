import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт «значения атрибутов у контрагентов» (#646): колонка
 * `counterparties.custom_fields` принадлежит модулю crm (I3), модуль
 * атрибутов считает её только через порт владельца данных (ADR-0012).
 * Значения пишет будущий CRM-контур (Н2), но миграция #631 уже переписывает
 * их ключи — usage-агрегат обязан видеть реальный урон при удалении.
 */
export const COUNTERPARTY_FIELD_VALUES_READER: InjectionToken = 'COUNTERPARTY_FIELD_VALUES_READER';

export interface CounterpartyFieldValuesReader {
  /** Число контрагентов (включая архивных), у которых ключ атрибута заполнен. */
  countValues(fieldId: string): Promise<number>;

  /** Число контрагентов с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countMultiValues?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` при сужении `multiple: true → false` (#1748). */
  normalizeSingleValues?(fieldId: string, tx?: TransactionClient): Promise<void>;
}
