import { describe, expect, it } from 'vitest';
import type { CreationForm, CustomFieldDefinition, FormulaNode } from '@nodus/contracts';
import { customFieldKey } from '@nodus/contracts';

import { emptyDraft, withNode, withTitle, withValue } from './task-create-draft.js';
import {
  applyAuthorDepartmentDefaults,
  applyManualFieldChange,
  authorDepartmentPrefill,
  createTrackingRefs,
  mergeFormulaPrefillIntoDraft,
  pruneDraftForForm,
  TITLE_KEY,
} from './task-create-prefill-model.js';

const FIELD_DEPT_ID = 'c0000000-0000-4000-8000-0000000000d1';
const FIELD_OTHER_ID = 'c0000000-0000-4000-8000-0000000000d2';
const FIELD_PRESET_ID = 'c0000000-0000-4000-8000-0000000000d3';
const FIELD_FORMULA_ID = 'c0000000-0000-4000-8000-0000000000d4';

const CF_DEPT = customFieldKey(FIELD_DEPT_ID);
const CF_OTHER = customFieldKey(FIELD_OTHER_ID);
const CF_PRESET = customFieldKey(FIELD_PRESET_ID);
const CF_FORMULA = customFieldKey(FIELD_FORMULA_ID);

/** Собирает фикстуру определения кастомного поля подразделения. */
const makeDef = (
  id: string,
  defaultValue: CustomFieldDefinition['defaultValue'],
): CustomFieldDefinition =>
  ({
    id,
    number: 1,
    type: 'department',
    name: 'Подразделение',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [] },
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }) as unknown as CustomFieldDefinition;

const DEFINITIONS: CustomFieldDefinition[] = [
  makeDef(FIELD_DEPT_ID, { kind: 'author_department' }),
  makeDef(FIELD_OTHER_ID, null),
  makeDef(FIELD_PRESET_ID, { kind: 'author_department' }),
  makeDef(FIELD_FORMULA_ID, { kind: 'author_department' }),
];

describe('authorDepartmentPrefill и applyAuthorDepartmentDefaults', () => {
  const form: CreationForm = {
    fields: [
      { key: 'assignee', label: null, required: false, preset: null },
      { key: CF_DEPT, label: null, required: false, preset: null },
      { key: CF_OTHER, label: null, required: false, preset: null },
      { key: CF_PRESET, label: null, required: false, preset: 'dept-preset' },
      {
        key: CF_FORMULA,
        label: null,
        required: false,
        preset: null,
        formula: { kind: 'literal', value: 'x' } as unknown as FormulaNode,
      },
    ],
    chips: [],
  };

  it('подбирает подразделение автора только для видимых неформульных полей без preset', () => {
    expect(authorDepartmentPrefill(form, DEFINITIONS, null)).toEqual({});
    expect(authorDepartmentPrefill(form, DEFINITIONS, 'dept-1')).toEqual({
      [CF_DEPT]: 'dept-1',
    });
  });

  it('applyAuthorDepartmentDefaults заполняет пустые нетронутые поля и не затирает ручной ввод', () => {
    const base = withValue(emptyDraft(), CF_OTHER, 'manual');
    const touched = new Set<string>([CF_PRESET]);
    const next = applyAuthorDepartmentDefaults(
      base,
      { [CF_DEPT]: 'dept-1', [CF_OTHER]: 'dept-2', [CF_PRESET]: 'dept-3' },
      touched,
    );
    expect(next.values).toEqual({
      [CF_OTHER]: 'manual',
      [CF_DEPT]: 'dept-1',
    });
  });
});

describe('pruneDraftForForm — очистка черновика при смене ветки старта (#1808 Р9)', () => {
  it('сохраняет общие слоты и контекст project (вкл. при пресете project), отбрасывая ушедшие слоты', () => {
    const initial = withNode(
      {
        ...emptyDraft({ projectId: 'proj-1' }),
        title: 'Заголовок',
        typeId: 'type-1',
        values: {
          project: 'proj-1',
          description: 'Общее описание',
          [CF_DEPT]: 'dept-1',
          [CF_OTHER]: 'уйдёт',
        },
      },
      'node-1',
    );

    const formWithoutProjectSlot: CreationForm = {
      fields: [
        { key: 'description', label: null, required: false, preset: null },
        { key: CF_DEPT, label: null, required: false, preset: null },
        { key: CF_OTHER, label: null, required: false, preset: 'hidden' },
      ],
      chips: [],
    };
    const pruned = pruneDraftForForm(initial, formWithoutProjectSlot);
    expect(pruned.values).toEqual({
      project: 'proj-1',
      description: 'Общее описание',
      [CF_DEPT]: 'dept-1',
    });
    expect(pruned.nodeId).toBe('node-1');

    const formWithProjectPreset: CreationForm = {
      fields: [
        { key: 'project', label: null, required: false, preset: 'proj-2' },
        { key: 'description', label: null, required: false, preset: null },
      ],
      chips: [],
    };
    // `project` остаётся в `draft.values` как контекст места для `useResolvedCreation`,
    // чтобы смена ветки с пресетом `project` не откатывала окно в цикл ре-рендеров.
    const prunedPreset = pruneDraftForForm(initial, formWithProjectPreset);
    expect(prunedPreset.values).toEqual({
      project: 'proj-1',
      description: 'Общее описание',
    });
  });
});

describe('mergeFormulaPrefillIntoDraft и applyManualFieldChange', () => {
  it('обновляет авто-слоты и заголовок, но не перетирает ручной ввод', () => {
    const refs = createTrackingRefs();
    const first = mergeFormulaPrefillIntoDraft(
      emptyDraft(),
      { title: 'Авто-название', description: 'Авто-описание', assignee: 'u1' },
      refs,
    );
    expect(first.title).toBe('Авто-название');
    expect(first.values).toEqual({ description: 'Авто-описание', assignee: 'u1' });
    expect(refs.autoTitle).toBe('Авто-название');

    const edited = applyManualFieldChange(first, 'assignee', 'u2', refs);
    expect(edited.values.assignee).toBe('u2');
    expect(refs.touched.has('assignee')).toBe(true);
    expect(refs.autoFilled.assignee).toBeUndefined();

    const second = mergeFormulaPrefillIntoDraft(
      edited,
      { title: 'Новое авто', description: 'Новое описание', assignee: 'u3' },
      refs,
    );
    expect(second.title).toBe('Новое авто');
    expect(second.values).toEqual({ description: 'Новое описание', assignee: 'u2' });

    refs.touched.add(TITLE_KEY);
    const manualTitle = withTitle(second, 'Ручное название');
    const third = mergeFormulaPrefillIntoDraft(
      manualTitle,
      { title: 'Перезапись?', description: 'Ещё описание' },
      refs,
    );
    expect(third.title).toBe('Ручное название');
    expect(third.values.description).toBe('Ещё описание');
  });

  it('applyManualFieldChange сбрасывает nodeId при смене project и сохраняет при неизменном', () => {
    const refs = createTrackingRefs();
    const base = withNode(
      { ...emptyDraft({ projectId: 'proj-1' }), values: { project: 'proj-1' } },
      'node-1',
    );

    const sameProject = applyManualFieldChange(base, 'project', 'proj-1', refs);
    expect(sameProject.nodeId).toBe('node-1');

    const otherField = applyManualFieldChange(base, 'description', 'Текст', refs);
    expect(otherField.nodeId).toBe('node-1');

    const switchedProject = applyManualFieldChange(base, 'project', 'proj-2', refs);
    expect(switchedProject.values.project).toBe('proj-2');
    expect(switchedProject.nodeId).toBeNull();
  });
});
