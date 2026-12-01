import type { CustomFieldValue, CustomFieldValues } from '@nodus/contracts';
import { ErrorCode } from '@nodus/contracts';
import { HttpResponse } from 'msw';

import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import {
  applyDemoPatch,
  type DemoFieldIssue,
} from '../../../../shared/mocks/data/custom-fields-rules.js';

/**
 * Патч атрибутов сотрудника в моках — как сервер (#814): только определения
 * с местом `bindings.employeeCard`, грамматика типа и живые ссылки; проверка
 * идёт ДО мутации, поэтому отказ не оставляет частичных правок. Один хелпер на
 * `/me` (свои значения) и `/:id` (админ).
 */
export function applyEmployeeFieldsPatch(
  current: CustomFieldValues,
  patch: Record<string, CustomFieldValue | null>,
): { next: CustomFieldValues; issues: DemoFieldIssue[] } {
  const employeeIds = new Set(
    demoCustomFieldDefinitions
      .filter((entry) => entry.bindings.employeeCard)
      .map((entry) => entry.id),
  );
  return applyDemoPatch(current, patch, employeeIds);
}

/** Ответ 422 с issues реестра — форма сервера (`CUSTOM_FIELD_VALUE_INVALID`). */
export function invalidCustomFieldResponse(issues: DemoFieldIssue[]) {
  return HttpResponse.json(
    {
      code: ErrorCode.CUSTOM_FIELD_VALUE_INVALID,
      message: 'Custom field value is invalid',
      details: { issues },
    },
    { status: 422 },
  );
}
