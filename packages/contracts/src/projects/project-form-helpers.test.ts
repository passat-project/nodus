import { describe, expect, it } from 'vitest';

import {
  SYSTEM_FIELD_IDS,
  systemFieldValue,
  isSystemFieldId,
} from '../custom-fields/system-fields.js';
import { formSlots, hasDuplicateSlots } from '../custom-fields/field-form.schemas.js';
import {
  effectiveProjectTypeForm,
  isProjectFolderNodeElement,
  projectTypeFormOf,
  projectTypeFormSchema,
  requiredProjectFields,
  missingProjectFields,
  clearedProjectFields,
} from './project.schemas.js';

/** Хелперы форм мест (Р10 #631): толерантное чтение, обязательные слоты,
 *  пропуски/очистки и дубль-детектор слотов. */

const CODE = SYSTEM_FIELD_IDS.projectCode;
const CLIENT = SYSTEM_FIELD_IDS.projectClient;

describe('system-fields', () => {
  it('systemFieldValue читает ключ, null/undefined безопасны', () => {
    expect(systemFieldValue({ [CODE]: 'ПР-1' }, CODE)).toBe('ПР-1');
    expect(systemFieldValue(null, CODE)).toBeUndefined();
    expect(systemFieldValue(undefined, CODE)).toBeUndefined();
    expect(systemFieldValue({ other: 1 }, CODE)).toBeUndefined();
  });

  it('isSystemFieldId распознаёт только посевные id', () => {
    expect(isSystemFieldId(CODE)).toBe(true);
    expect(isSystemFieldId(SYSTEM_FIELD_IDS.nodeCode)).toBe(true);
    expect(isSystemFieldId('not-even-a-uuid')).toBe(false);
    expect(isSystemFieldId('11111111-1111-4111-8111-111111111111')).toBe(false);
  });
});

describe('hasDuplicateSlots', () => {
  it('дубль fieldId — true, уникальные — false', () => {
    expect(
      hasDuplicateSlots([
        { fieldId: CODE, state: 'required' },
        { fieldId: CODE, state: 'optional' },
      ]),
    ).toBe(true);
    expect(
      hasDuplicateSlots([
        { fieldId: CODE, state: 'required' },
        { fieldId: CLIENT, state: 'optional' },
      ]),
    ).toBe(false);
    expect(hasDuplicateSlots([])).toBe(false);
  });
});

describe('form мест: чтение и обязательные слоты', () => {
  const form = {
    fields: [
      { fieldId: CODE, state: 'required' as const },
      { fieldId: CLIENT, state: 'optional' as const },
    ],
  };

  it('projectTypeFormOf: форма на месте — как есть, битое — умолчание', () => {
    expect(projectTypeFormOf({ form })).toEqual(form);
    expect(projectTypeFormOf({})).toEqual({ fields: [] });
    expect(projectTypeFormOf({ form: { fields: 'мусор' } })).toEqual({ fields: [] });
  });

  it('projectTypeFormOf: при >30 слотах или единичном битом элементе сохраняет обязательные поля вместо сброса в [] (#1918)', () => {
    const thirtyOneSlots = Array.from({ length: 31 }, (_, i) => ({
      fieldId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      state: i === 0 ? ('required' as const) : ('optional' as const),
    }));
    const recovered = projectTypeFormOf({ form: { fields: thirtyOneSlots, windowWidth: 'wide' } });
    expect(recovered.fields).toHaveLength(31);
    expect(recovered.windowWidth).toBe('wide');
    expect(requiredProjectFields(recovered)).toEqual([thirtyOneSlots[0]!.fieldId]);

    const withBadItem = projectTypeFormOf({
      form: {
        fields: [
          { fieldId: CODE, state: 'required' },
          { broken: true },
          { fieldId: CODE, state: 'optional' },
        ],
      },
    });
    expect(withBadItem.fields).toEqual([{ fieldId: CODE, state: 'required' }]);
    expect(requiredProjectFields(withBadItem)).toEqual([CODE]);
  });

  it('requiredProjectFields — только required-слоты', () => {
    expect(requiredProjectFields(form)).toEqual([CODE]);
  });

  it('missingProjectFields: без значения и пустой строкой — пропуск', () => {
    expect(missingProjectFields(form, {})).toEqual([CODE]);
    expect(missingProjectFields(form, { customFields: { [CODE]: 'ПР-1' } })).toEqual([]);
    expect(missingProjectFields(form, { customFields: { [CODE]: '   ' } })).toEqual([CODE]);
    expect(missingProjectFields(form, { customFields: {} })).toEqual([CODE]);
  });

  it('clearedProjectFields — обязательные, которые патч очищает', () => {
    expect(clearedProjectFields([CODE, CLIENT], { [CODE]: null, [CLIENT]: 'Акционер' })).toEqual([
      CODE,
    ]);
    expect(clearedProjectFields([CODE], { [CODE]: 'ПР-2' })).toEqual([]);
    expect(clearedProjectFields([CODE], {})).toEqual([]);
  });
});

describe('effectiveProjectTypeForm (#646)', () => {
  const DELETED = '00000000-0000-4000-8000-0000000000ff';

  it('required-слот удалённого определения не блокирует создание', () => {
    const type = {
      form: {
        fields: [
          { fieldId: CODE, state: 'required' },
          { fieldId: DELETED, state: 'required' },
        ],
      },
    };
    // В реестре осталось только «Шифр»: слот удалённого отфильтрован.
    const effective = effectiveProjectTypeForm(type, [{ id: CODE }]);
    expect(formSlots(effective)).toEqual([{ fieldId: CODE, state: 'required' }]);
    expect(missingProjectFields(effective, { customFields: { [CODE]: 'ПР-1' } })).toEqual([]);
  });

  it('слот отвязанного атрибута (нет в bound-определениях) тоже отфильтрован', () => {
    const type = {
      form: {
        fields: [
          { fieldId: CODE, state: 'required' },
          { fieldId: CLIENT, state: 'required' },
        ],
      },
    };
    const effective = effectiveProjectTypeForm(type, [{ id: CODE }]);
    expect(formSlots(effective).map((slot) => slot.fieldId)).toEqual([CODE]);
  });

  it('модульные элементы структуры (folder_node, folder_tree_preview, starter_works) валидируются и фильтруются по живому дереву (#468)', () => {
    const valid = projectTypeFormSchema.safeParse({
      windowWidth: 'wide',
      fields: [
        { kind: 'folder_node', treeNodeId: 'stage', width: 'half', display: 'chips' },
        { kind: 'folder_node', treeNodeId: 'building', width: 'full' },
        { kind: 'folder_tree_preview', id: 'dtree001' },
        { kind: 'starter_works', id: 'dworks01' },
      ],
    });
    expect(valid.success).toBe(true);

    // Дубликаты узла или блока структуры отклоняются схемой.
    expect(
      projectTypeFormSchema.safeParse({
        fields: [
          { kind: 'folder_node', treeNodeId: 'stage' },
          { kind: 'folder_node', treeNodeId: 'stage' },
        ],
      }).success,
    ).toBe(false);
    expect(
      projectTypeFormSchema.safeParse({
        fields: [
          { kind: 'folder_tree_preview', id: 'dtree001' },
          { kind: 'folder_tree_preview', id: 'dtree002' },
        ],
      }).success,
    ).toBe(false);

    // effectiveProjectTypeForm отфильтровывает удалённый из folderTree узел.
    const effective = effectiveProjectTypeForm(
      {
        form: {
          fields: [
            { kind: 'folder_node', treeNodeId: 'stage' },
            { kind: 'folder_node', treeNodeId: 'removed_node' },
          ],
        },
        folderTree: [{ id: 'stage' }],
      },
      [],
    );
    expect(effective.fields.filter(isProjectFolderNodeElement).map((e) => e.treeNodeId)).toEqual([
      'stage',
    ]);
  });
});
