import { Injectable } from '@nestjs/common';

import { UsersRepository } from '../users.repository.js';
import type { EmployeeFieldValuesReader } from './employee-field-values.port.js';

/**
 * Реализация порта значений атрибутов сотрудников (#814): счётчик по колонке
 * `users.custom_fields`. Читает владелец таблицы — directory (I3).
 */
@Injectable()
export class EmployeeFieldValuesProvider implements EmployeeFieldValuesReader {
  constructor(private readonly users: UsersRepository) {}

  countValues(fieldId: string): Promise<number> {
    return this.users.countCustomFieldValues(fieldId);
  }
}
