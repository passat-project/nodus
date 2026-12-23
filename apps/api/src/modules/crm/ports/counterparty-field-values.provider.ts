import { Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { CounterpartiesRepository } from '../counterparties/counterparties.repository.js';
import type { CounterpartyFieldValuesReader } from './counterparty-field-values.port.js';

/** Реализация read-порта значений атрибутов контрагентов (#646): таблицы
 *  crm читаются собственным репозиторием модуля. */
@Injectable()
export class CounterpartyFieldValuesProvider implements CounterpartyFieldValuesReader {
  constructor(private readonly counterparties: CounterpartiesRepository) {}

  countValues(fieldId: string): Promise<number> {
    return this.counterparties.countCustomFieldValues(fieldId);
  }

  /** Число контрагентов с > 1 значением в массиве атрибута (#1748). */
  countMultiValues(fieldId: string, tx?: TransactionClient): Promise<number> {
    return this.counterparties.countCustomFieldMultiValues(fieldId, tx);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в контрагентах при сужении `multiple` (#1748). */
  normalizeSingleValues(fieldId: string, tx?: TransactionClient): Promise<void> {
    return this.counterparties.normalizeCustomFieldSingleValues(fieldId, tx);
  }
}
