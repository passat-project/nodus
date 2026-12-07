import { HttpResponse } from 'msw';
import { ErrorCode } from '@nodus/contracts';

/** Отказы места «Карточка сотрудника» (#814) в мок-сервере: те же коды и
 *  статусы, что у API. Вынесено из `custom-fields-mock-utils.ts` (I5). */

function error(code: string, message: string, status: number, details?: unknown) {
  return HttpResponse.json({ code, message, ...(details ? { details } : {}) }, { status });
}

/** Запреты «Карточки сотрудника»: вместе с глобальной переменной нельзя
 *  (`CUSTOM_FIELD_BINDING_INVALID`), счётчику недоступна
 *  (`VALIDATION_FAILED` 422 `details.reason='employee_counter'`). Механики
 *  мест-записей (умолчание/отчёты/формулы/нумерация) разрешены: они относятся
 *  к записям, карточка их не исполняет. */
export function requiredOnInviteIssue(input: {
  requiredOnInvite?: boolean;
  employeeCard?: boolean;
  isCompany?: boolean;
}): ReturnType<typeof error> | null {
  if (input.requiredOnInvite !== true) return null;
  if (input.isCompany === true || input.employeeCard !== true) {
    return error(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Required on invite is available only for the employee card',
      422,
      { reason: 'required_without_employee' },
    );
  }
  return null;
}

export function employeeCardIssue(input: {
  type: string;
  isCompany?: boolean;
  employeeCard?: boolean;
}): ReturnType<typeof error> | null {
  if (input.employeeCard !== true) return null;
  if (input.isCompany) {
    return error(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Employee card cannot be a company variable',
      422,
      { reason: 'employee_company' },
    );
  }
  if (input.type === 'counter') {
    return error(ErrorCode.VALIDATION_FAILED, 'Counter is unavailable in the employee card', 422, {
      reason: 'employee_counter',
    });
  }
  return null;
}
