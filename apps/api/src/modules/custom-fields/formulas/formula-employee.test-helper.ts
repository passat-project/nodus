import { vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { EmployeeFormulaRecord } from '../../directory/ports/employee-formula-values.port.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { FormulaRecordData, RecordValuesReader } from '../ports/record-values.port.js';
import { metaOf, type FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Фикстуры для тестов `EMPLOYEE_FORMULA_VALUES`, `current_user`/`record_user` и `FormulaTitleService` (#1808). */

export const U_OLYA = '10000000-0000-4000-8000-000000000001';
export const U_PETYA = '10000000-0000-4000-8000-000000000002';
export const PROJ_1 = '20000000-0000-4000-8000-000000000001';
export const CF_EMP_TAG = '30000000-0000-4000-8000-000000000001';
export const CF_USER_REF = '30000000-0000-4000-8000-000000000002';
export const DICT_ITEM_1 = '40000000-0000-4000-8000-000000000001';

/** Тестовый авторизованный пользователь — Ольга Иванова (базовая роль сотрудника с `directory.read`). */
export const ACTOR_OLYA: AuthUser = {
  id: U_OLYA,
  email: 'olya@example.com',
  displayName: 'Ольга Иванова',
  permissions: [Permission.DIRECTORY_READ],
  departmentId: null,
  companyTimezone: 'Europe/Minsk',
};

/** Создаёт тестовое определение кастомного поля. */
function makeDef(
  over: Partial<FieldDefinitionRow> & { id: string; number: number },
): FieldDefinitionRow {
  return {
    type: 'text',
    name: 'Поле',
    hint: null,
    settings: {},
    defaultValue: null,
    reportIndexed: false,
    isCompany: false,
    employeeCard: false,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    bindings: [],
    companyValue: null,
    ...over,
  } as FieldDefinitionRow;
}

const DEF_EMP_ENUM = makeDef({
  id: CF_EMP_TAG,
  number: 10,
  type: 'enum',
  name: 'Категория сотрудника',
  employeeCard: true,
  bindings: [],
});

const DEF_USER_REF = makeDef({
  id: CF_USER_REF,
  number: 11,
  type: 'user',
  name: 'Согласующий',
  bindings: [
    {
      id: 'b1',
      definitionId: CF_USER_REF,
      targetKind: 'process_type',
      targetId: 't1',
      defaultFormula: null,
      numberOnCreate: false,
    },
  ] as never,
});

/** Собирает снимок реестра полей для тестов сотрудников в формулах. */
export function makeEmployeeFormulaSnapshot(
  rows: FieldDefinitionRow[] = [DEF_EMP_ENUM, DEF_USER_REF],
): FormulaRegistrySnapshot {
  return {
    meta: metaOf(rows),
    byNumber: new Map(rows.map((r) => [r.number, r])),
    byId: new Map(rows.map((r) => [r.id, r])),
    bindingFormulas: new Map(),
  };
}

/** Создаёт мок читателя справочников с элементом `DICT_ITEM_1`. */
export function makeEmployeeDictionaryReader(): DictionaryReader {
  return {
    dictionaryRefs: vi.fn(async () => []),
    itemRefs: vi.fn(async (ids: readonly string[]) =>
      ids.includes(DICT_ITEM_1)
        ? [
            {
              id: DICT_ITEM_1,
              dictionaryId: 'd1',
              code: 'PART',
              name: 'Неполная',
              color: null,
              isActive: true,
            },
          ]
        : [],
    ),
    activeItemRef: vi.fn(async () => null),
    itemsOf: vi.fn(async () => []),
    dictionaryIdByCode: vi.fn(async () => null),
    activeItemByCode: vi.fn(async () => null),
  };
}

/** Создаёт мок читателя записей по переданному словарю `id -> FormulaRecordData`. */
export function makeEmployeeRecordReader(
  records: Record<string, FormulaRecordData>,
): RecordValuesReader {
  return {
    record: vi.fn(async (_kind, id) => records[id] ?? null),
    subtasks: vi.fn(async () => []),
    relatedTasks: vi.fn(async () => []),
    nodeTasks: vi.fn(async () => []),
    projectNodes: vi.fn(async () => []),
  };
}

/** Профиль Ольги для тестов формул сотрудников. */
export const OLYA_PROFILE: EmployeeFormulaRecord = {
  id: U_OLYA,
  values: { [CF_EMP_TAG]: DICT_ITEM_1 },
  system: {
    displayName: 'Ольга Иванова',
    workRate: 0.5,
    position: 'Инженер',
    departmentName: 'Отдел КЖ',
    roles: ['Сотрудник', 'Нормоконтролёр'],
  },
};

/** Профиль Петра для тестов формул сотрудников. */
export const PETYA_PROFILE: EmployeeFormulaRecord = {
  id: U_PETYA,
  values: {},
  system: {
    displayName: 'Пётр Петров',
    workRate: 1,
    position: 'ГИП',
    departmentName: 'Отдел АР',
    roles: ['Сотрудник'],
  },
};
