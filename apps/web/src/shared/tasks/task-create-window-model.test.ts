import { describe, expect, it } from 'vitest';
import {
  customFieldKey,
  normalizeTypeConfig,
  type CreationForm,
  type CustomFieldDefinition,
  type ProcessType,
} from '@nodus/contracts';

import { emptyDraft } from './task-create-draft.js';
import {
  authorDepartmentPrefill,
  computeTaskCreateState,
  resolveEffectiveProjectContext,
} from './task-create-window-model.js';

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

describe('computeTaskCreateState и resolveEffectiveProjectContext со скрытым пресетом project (#1390)', () => {
  const PROJECT_A = '11111111-1111-4111-8111-111111111111';
  const PROJECT_B = '22222222-2222-4222-8222-222222222222';
  const hiddenProjectType = {
    id: 'type-overtime',
    code: 'overtime',
    name: 'Переработка',
    category: 'task',
    config: normalizeTypeConfig({
      creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: false },
    }),
    creationForm: {
      fields: [{ key: 'project', label: null, required: false, preset: '' }],
      chips: [],
    },
  } as unknown as ProcessType;

  it('не блокирует «Создать» (missingProject=false), когда проект задан скрытым пресетом', () => {
    const initial = emptyDraft({ title: 'Заявка' });
    const state = computeTaskCreateState({
      shownType: hiddenProjectType,
      form: hiddenProjectType.creationForm!,
      draft: initial,
      initial,
      autoTypeId: null,
      fieldDefs: [],
      invalidKeys: new Set(),
      structureRequired: false,
      structureLoading: false,
      preview: false,
      companyTimezone: 'Europe/Minsk',
    });
    expect(state.canSubmit).toBe(true);
    expect(state.missingCount).toBe(0);
    expect(state.missingText).toBe('');
  });

  it('resolveEffectiveProjectContext отделяет чужой prefill.projectId от скрытого пресета', () => {
    const maskedForm: CreationForm = {
      fields: [{ key: 'project', label: null, required: false, preset: '' }],
      chips: [],
    };
    const busyStructure = {
      nodes: [{ id: 'n1', kindId: null }],
      loading: false,
      required: true,
      visible: true,
    } as never;
    expect(resolveEffectiveProjectContext(maskedForm, PROJECT_A, busyStructure)).toMatchObject({
      formulaProjectId: null,
      structureMatchesProject: false,
      shownStructure: { required: false, visible: false },
    });

    const knownForm: CreationForm = {
      fields: [{ key: 'project', label: null, required: false, preset: PROJECT_B }],
      chips: [],
    };
    expect(resolveEffectiveProjectContext(knownForm, PROJECT_A, busyStructure)).toMatchObject({
      formulaProjectId: PROJECT_B,
      structureMatchesProject: false,
      shownStructure: { required: false, visible: false },
    });
    expect(resolveEffectiveProjectContext(knownForm, PROJECT_B, busyStructure)).toMatchObject({
      formulaProjectId: PROJECT_B,
      structureMatchesProject: true,
      shownStructure: busyStructure,
    });

    const normalForm: CreationForm = { fields: [], chips: [] };
    expect(resolveEffectiveProjectContext(normalForm, PROJECT_A, busyStructure)).toMatchObject({
      formulaProjectId: PROJECT_A,
      structureMatchesProject: true,
      shownStructure: busyStructure,
    });
  });
});
