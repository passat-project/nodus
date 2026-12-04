import { describe, expect, it } from 'vitest';
import { customFieldKey, type CreationForm, type CustomFieldDefinition } from '@nodus/contracts';

import { authorDepartmentPrefill } from './task-create-window-model.js';

/** Предзаполнение атрибутов подразделения автора в окне создания задачи (#437). */
describe('authorDepartmentPrefill', () => {
  const fieldId = '11111111-1111-4111-8111-111111111111';
  const fieldKey = customFieldKey(fieldId);

  const deptField = {
    id: fieldId,
    number: 1,
    name: 'Подразделение',
    type: 'department',
    defaultValue: { kind: 'author_department' },
    bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as unknown as CustomFieldDefinition;

  const form: CreationForm = {
    fields: [
      { key: fieldKey, label: null, required: true, preset: null },
      { key: 'description', label: null, required: false, preset: null },
    ],
    chips: [],
  };

  it('подставляет departmentId текущего пользователя в видимый слот с author_department', () => {
    expect(authorDepartmentPrefill(form, [deptField], 'dep-42')).toEqual({
      [fieldKey]: 'dep-42',
    });
  });

  it('не подставляет ничего, если у пользователя нет подразделения или слот скрыт', () => {
    expect(authorDepartmentPrefill(form, [deptField], null)).toEqual({});
    const hiddenForm: CreationForm = {
      fields: [{ key: fieldKey, label: null, required: false, preset: 'dep-99' }],
      chips: [],
    };
    expect(authorDepartmentPrefill(hiddenForm, [deptField], 'dep-42')).toEqual({});
  });
});
