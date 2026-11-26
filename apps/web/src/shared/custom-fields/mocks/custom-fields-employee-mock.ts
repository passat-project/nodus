import { HttpResponse } from 'msw';
import { ErrorCode } from '@nodus/contracts';

/** Отказы мок-сервера у атрибута сотрудника (#814): те же коды и статусы,
 *  что у API. Вынесено из `custom-fields-mock-utils.ts` (I5). */

function error(code: string, message: string, status: number, details?: unknown) {
  return HttpResponse.json({ code, message, ...(details ? { details } : {}) }, { status });
}

/** Отказ точечной привязки/снятия: 422 `CUSTOM_FIELD_BINDING_INVALID`
 *  (`reason:'employee'`) — механика запрещена, а не «связи нет». */
export function employeeBindingIssue(definition: {
  isEmployee: boolean;
}): ReturnType<typeof error> | null {
  return definition.isEmployee
    ? error(ErrorCode.CUSTOM_FIELD_BINDING_INVALID, 'Employee attribute has no bindings', 422, {
        reason: 'employee',
      })
    : null;
}

/** Отказ механик, которых у атрибута сотрудника нет: счётчик, умолчание,
 *  отчёты, нумерация — `VALIDATION_FAILED` 422 с `details.reason`; привязки и
 *  формулы привязок (непустые) — `CUSTOM_FIELD_BINDING_INVALID` 422. Пустые
 *  bindings/`bindingFormulas` и `defaultValue: null` допустимы (C25). */
export function employeeKindIssue(input: {
  type: string;
  isCompany?: boolean;
  defaultValue?: unknown;
  reportIndexed?: boolean;
  bindings?: {
    processTypeIds: readonly string[];
    projectTypeIds: readonly string[];
    nodeKindIds: readonly string[];
  };
  bindingFormulas?: Record<string, unknown>;
  numbering?: unknown;
  numberingOnCreate?: unknown;
}): ReturnType<typeof error> | null {
  const bound =
    input.bindings !== undefined &&
    (input.bindings.processTypeIds.length > 0 ||
      input.bindings.projectTypeIds.length > 0 ||
      input.bindings.nodeKindIds.length > 0);
  if (input.isCompany || bound || Object.keys(input.bindingFormulas ?? {}).length > 0) {
    return error(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Employee attribute cannot have bindings',
      422,
      { reason: 'employee' },
    );
  }
  const reason =
    input.type === 'counter'
      ? 'employee_counter'
      : input.defaultValue !== undefined && input.defaultValue !== null
        ? 'employee_default'
        : input.reportIndexed === true
          ? 'employee_reports'
          : input.numbering !== undefined || input.numberingOnCreate !== undefined
            ? 'employee_numbering'
            : null;
  return reason
    ? error(ErrorCode.VALIDATION_FAILED, 'Employee attribute option is unavailable', 422, {
        reason,
      })
    : null;
}
