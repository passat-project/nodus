import type { CustomFieldBindings } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/**
 * Место использования «Карточка сотрудника» (#814): не вид атрибута, а
 * последняя галочка «Где используется». Механики мест-записей (умолчание,
 * отчёты, формулы, нумерация) к карточке не применяются — их присутствие
 * допустимо и относится к местам-записям; значение сотрудника всегда
 * вводится вручную.
 *
 * Два запрета:
 * - вместе с глобальной переменной — `CUSTOM_FIELD_BINDING_INVALID` (422):
 *   семантика значений разная (одно на компанию vs у каждого сотрудника);
 * - у счётчика — `VALIDATION_FAILED` 422 `details.reason='employee_counter'`:
 *   номер выдаёт движок по месту-записи, карточке выдать нечем.
 */
export function assertEmployeeCardShape(
  employeeCard: boolean | undefined,
  body: { type: string; isCompany?: boolean },
): void {
  if (employeeCard !== true) return;
  if (body.isCompany === true) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Employee card cannot be a company variable',
      { reason: 'employee_company' },
    );
  }
  if (body.type === 'counter') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Counter is unavailable in the employee card',
      { reason: 'employee_counter' },
      422,
    );
  }
}

/** Место «Карточка сотрудника» отмечено в наборе привязок. */
export function employeeCardOf(bindings: CustomFieldBindings | undefined): boolean {
  return bindings?.employeeCard === true;
}
