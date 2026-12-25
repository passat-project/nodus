import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { makeTaskCardFields } from './task-card-fields.js';

/** Реестр блоков карточки канбана (#403, #632, #1426): базовые поля и
 *  контекстные атрибуты выбранного типа задач. */

const FIELD = '55000000-0000-4000-8000-000000000001';
const OTHER_FIELD = '55000000-0000-4000-8000-000000000002';
const TYPE_A = '31000000-0000-4000-8000-000000000001';
const TYPE_B = '31000000-0000-4000-8000-000000000002';

function attribute(extra: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: FIELD,
    number: 1,
    type: 'text',
    name: 'Марка',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [TYPE_A],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    processCategories: ['task'],
    sortOrder: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  };
}

describe('makeTaskCardFields (#403, #1426)', () => {
  it('тип задачи — поле карточки, видимое по умолчанию', () => {
    expect(makeTaskCardFields().find((f) => f.id === 'type')).toMatchObject({
      id: 'type',
      label: ui.tasks.fieldType,
      defaultVisible: true,
    });
  });

  it('в режиме «Все типы» (без typeId) кастомные атрибуты в карточку не попадают (#1426)', () => {
    const fields = makeTaskCardFields({ definitions: [attribute()] });
    expect(fields.some((f) => f.group === 'attributes')).toBe(false);
  });

  it('при выборе конкретного типа попадают только привязанные к нему атрибуты (#1426)', () => {
    const fieldOfA = attribute();
    const fieldOfB = attribute({
      id: OTHER_FIELD,
      name: 'Причина отклонения',
      bindings: {
        processTypeIds: [TYPE_B],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
    });
    const fields = makeTaskCardFields({ typeId: TYPE_A, definitions: [fieldOfA, fieldOfB] });
    expect(fields.find((f) => f.id === `cf.${FIELD}`)).toMatchObject({
      id: `cf.${FIELD}`,
      label: 'Марка',
      defaultVisible: false,
      group: 'attributes',
      attribute: fieldOfA,
    });
    expect(fields.find((f) => f.id === `cf.${OTHER_FIELD}`)).toBeUndefined();
  });

  it('атрибут письма в карточку задачи не попадает даже при совпадении id', () => {
    const letterField = attribute({ processCategories: ['letter'] });
    expect(
      makeTaskCardFields({ typeId: TYPE_A, definitions: [letterField] }).some(
        (f) => f.group === 'attributes',
      ),
    ).toBe(false);
  });

  it('«Проект» скрывается контекстом доски или полностью убирается при отключённом модуле', () => {
    const fields = makeTaskCardFields({
      projectVisible: false,
      typeId: TYPE_A,
      definitions: [attribute()],
    });
    expect(fields.find((f) => f.id === 'project')?.defaultVisible).toBe(false);
    expect(fields.find((f) => f.id === `cf.${FIELD}`)?.defaultVisible).toBe(false);

    const withoutProjects = makeTaskCardFields({ projectAvailable: false });
    expect(withoutProjects.find((f) => f.id === 'project')).toBeUndefined();
  });

  it('содержит все поля ролей участников, чек-листа и вложений для настройки в шестерёнке (#1901)', () => {
    const fields = makeTaskCardFields();
    const byId = new Map(fields.map((f) => [f.id, f]));
    expect(byId.get('creator')).toMatchObject({ defaultVisible: true });
    expect(byId.get('assignee')).toMatchObject({ defaultVisible: true });
    expect(byId.get('coexecutors')).toMatchObject({ defaultVisible: true });
    expect(byId.get('observers')).toMatchObject({ defaultVisible: true });
    expect(byId.get('checklist')).toMatchObject({ defaultVisible: true });
    expect(byId.get('attachments')).toMatchObject({ defaultVisible: true });
  });
});
