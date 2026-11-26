import type { CustomFieldBindings } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/** Есть ли в наборе хотя бы одна привязка (пустой набор допустим, C25). */
function hasBindings(bindings: CustomFieldBindings | undefined): boolean {
  return (
    bindings !== undefined &&
    (bindings.processTypeIds.length > 0 ||
      bindings.projectTypeIds.length > 0 ||
      bindings.nodeKindIds.length > 0)
  );
}

/**
 * Атрибут сотрудника (#814): вид без привязок и без механик записей.
 * Непустые bindings/company/формулы привязок — `CUSTOM_FIELD_BINDING_INVALID`
 * (422, `reason:'employee'`); счётчик, умолчание, отчёты и нумерация —
 * `VALIDATION_FAILED` с явным 422 и `details.reason` (C17: по умолчанию
 * VALIDATION_FAILED мапится в 400). Пустые bindings/`bindingFormulas` и
 * `defaultValue: null` допустимы — окно их не отправляет (C25).
 */
export function assertEmployeeShape(
  isEmployee: boolean,
  body: {
    type: string;
    isCompany?: boolean;
    defaultValue?: unknown;
    reportIndexed?: boolean;
    bindings?: CustomFieldBindings;
    bindingFormulas?: Record<string, unknown>;
    numbering?: unknown;
    numberingOnCreate?: unknown;
  },
): void {
  if (!isEmployee) return;
  if (
    body.isCompany ||
    hasBindings(body.bindings) ||
    Object.keys(body.bindingFormulas ?? {}).length > 0
  ) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Employee attribute cannot have bindings',
      { reason: 'employee' },
    );
  }
  const reason =
    body.type === 'counter'
      ? 'employee_counter'
      : body.defaultValue !== undefined && body.defaultValue !== null
        ? 'employee_default'
        : body.reportIndexed === true
          ? 'employee_reports'
          : body.numbering !== undefined || body.numberingOnCreate !== undefined
            ? 'employee_numbering'
            : null;
  if (reason !== null) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Employee attribute option is unavailable',
      { reason },
      422,
    );
  }
}
