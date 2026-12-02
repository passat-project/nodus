import type { CustomFieldValues } from '@nodus/contracts';

import { fieldIds } from './field-ids.js';

/** Значения кастомных атрибутов сотрудников (#814): у части сотрудников
 *  заполнены, у остальных — пусто (карточка показывает «Не задано»).
 *  Вынесено из `users.ts` (I5): демо-профили и атрибуты — разные данные. */
const demoEmployeeCustomFields: Record<number, CustomFieldValues> = {
  1: {
    [fieldIds.employeeLegalPosition]: 'БИМ-менеджер',
    [fieldIds.employeeLegalDepartment]: 'Группа ГИПов',
  },
  2: {
    [fieldIds.employeeLegalPosition]: 'Инженер-проектировщик 1 категории',
  },
  7: {
    [fieldIds.employeeLegalPosition]: 'Директор',
    [fieldIds.employeeLegalDepartment]: 'ПассатПроект',
  },
};

export function employeeCustomFieldsOf(n: number): CustomFieldValues {
  return { ...(demoEmployeeCustomFields[n] ?? {}) };
}
