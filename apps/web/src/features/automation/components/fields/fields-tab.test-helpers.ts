import type { CustomFieldDefinition } from '@nodus/contracts';

/** Фикстуры вкладки «Атрибуты» (I5): вынесены из fields-tab.test.tsx. */

export const TASK_TYPE = '20000000-0000-4000-8000-000000000901';
export const LETTER_TYPE = '20000000-0000-4000-8000-000000000910';
export const NODE_KIND = '40000000-0000-4000-8000-000000000001';
export const INVOICE = 'c0000000-0000-4000-8000-0000000000d1';
export const GLOBAL_FLAG = 'c0000000-0000-4000-8000-0000000000d2';
export const UNBOUND = 'c0000000-0000-4000-8000-0000000000d3';
export const STAMP = '2026-11-01T10:00:00.000Z';

export function definition(
  id: string,
  extra: Partial<CustomFieldDefinition>,
): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type: 'text',
    name: 'Атрибут',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  };
}

export const EMPLOYEE_FIELD = 'c0000000-0000-4000-8000-0000000000d4';

/** Реестр: атрибут задач/писем, глобальная переменная, атрибут вида папок. */
export const definitions: CustomFieldDefinition[] = [
  definition(INVOICE, {
    name: '№ накладной',
    hint: 'Номер из накладной поставщика',
    bindings: {
      processTypeIds: [TASK_TYPE, LETTER_TYPE],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
  }),
  definition(GLOBAL_FLAG, { type: 'bool', name: 'Флаг компании', isCompany: true, sortOrder: 1 }),
  definition(UNBOUND, {
    name: 'Шифр сметы',
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [NODE_KIND],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 2,
  }),
];
