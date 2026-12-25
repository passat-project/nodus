import { describe, expect, it } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_ID, filtersStrings, type SavedView } from '@nodus/contracts';

import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import type { FilterFieldDef } from './list-filters.js';
import { resolveToolbarChips } from './list-toolbar-chips.js';

interface Row {
  id: string;
}

const DEFS: FilterFieldDef<Row>[] = [
  {
    id: 'status',
    label: 'Статус',
    type: 'select',
    options: [
      { value: 'active', label: 'Работает' },
      { value: 'deactivated', label: 'Уволен' },
    ],
    match: () => true,
  },
  {
    id: 'department',
    label: 'Подразделение',
    type: 'select',
    options: [{ value: 'd1', label: 'Группа BIM' }],
    match: () => true,
  },
  {
    id: 'position',
    label: 'Должность',
    type: 'select',
    options: [{ value: 'p1', label: 'ГИП' }],
    match: () => true,
  },
  {
    id: CLOSED_SLICE_FIELD_ID,
    label: 'Завершённые',
    type: 'select',
    options: [{ value: '14', label: 'За 14 дн.' }],
    match: () => true,
  },
];

const SAVED_VIEW: SavedView = {
  id: 'v-1',
  name: 'Работающие BIM-инженеры',
  entity: 'employee',
  scope: { kind: 'journal', viewKey: 'directory.employees' },
  level: 'company',
  filter: [],
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

describe('resolveToolbarChips (#1873)', () => {
  it('для активного сохранённого фильтра показывает один чип с его названием и условиями в title', () => {
    const res = resolveToolbarChips({
      toolbar: { filters: { status: 'active', department: 'd1', position: 'p1' } },
      activeDefs: DEFS.slice(0, 3),
      workspace: {
        activeViewId: 'v-1',
        activeBuiltinId: null,
        views: [SAVED_VIEW],
        hasComplexTree: false,
        actorLabels: {},
      },
      maxConditionChips: 2,
    });

    expect(res.named).toEqual({
      label: 'Работающие BIM-инженеры',
      title:
        'Работающие BIM-инженеры (Статус: Работает, Подразделение: Группа BIM, Должность: ГИП)',
      isComplex: false,
    });
    expect(res.conditions).toEqual([]);
    expect(res.overflow).toEqual([]);
  });

  it('для активного встроенного пресета с условиями показывает его название, а для пресета-сброса — пусто', () => {
    const presets = [
      { id: 'active', name: 'Работающие', state: { status: 'active' } },
      { id: 'all', name: 'Все сотрудники', state: {} },
    ];

    const active = resolveToolbarChips({
      toolbar: { filters: { status: 'active' } },
      activeDefs: [DEFS[0]!],
      builtinPresets: presets,
      workspace: {
        activeViewId: null,
        activeBuiltinId: 'active',
        views: [],
        hasComplexTree: false,
        actorLabels: {},
      },
    });
    expect(active.named?.label).toBe('Работающие');
    expect(active.conditions).toEqual([]);

    const reset = resolveToolbarChips({
      toolbar: { filters: {} },
      activeDefs: [],
      builtinPresets: presets,
      workspace: {
        activeViewId: null,
        activeBuiltinId: 'all',
        views: [],
        hasComplexTree: false,
        actorLabels: {},
      },
    });
    expect(reset.named).toBeNull();
    expect(reset.conditions).toEqual([]);
  });

  it('для recent_14d без доп. полей показывает чип среза, а с доп. полем — оба условия', () => {
    const onlySlice = resolveToolbarChips({
      toolbar: { filters: { [CLOSED_SLICE_FIELD_ID]: '14' } },
      activeDefs: [DEFS[3]!],
      workspace: {
        activeViewId: null,
        activeBuiltinId: BUILTIN_TASK_RECENT_14D_ID,
        views: [],
        hasComplexTree: false,
        actorLabels: {},
      },
      maxConditionChips: 2,
    });
    expect(onlySlice.named?.label).toBe(filtersStrings.panel.builtinRecent14d);
    expect(onlySlice.named?.resetFieldId).toBe(CLOSED_SLICE_FIELD_ID);

    const withExtra = resolveToolbarChips({
      toolbar: { filters: { [CLOSED_SLICE_FIELD_ID]: '14', department: 'd1' } },
      activeDefs: [DEFS[3]!, DEFS[1]!],
      workspace: {
        activeViewId: null,
        activeBuiltinId: BUILTIN_TASK_RECENT_14D_ID,
        views: [],
        hasComplexTree: false,
        actorLabels: {},
      },
      maxConditionChips: 2,
    });
    expect(withExtra.named).toBeNull();
    expect(withExtra.conditions.map((c) => c.id)).toEqual([CLOSED_SLICE_FIELD_ID, 'department']);
  });

  it('при 3+ ручных условиях схлопывает хвост в overflow (+N), не делая колбасу', () => {
    const res = resolveToolbarChips({
      toolbar: { filters: { status: 'active', department: 'd1', position: 'p1' } },
      activeDefs: DEFS.slice(0, 3),
      maxConditionChips: 2,
    });

    expect(res.named).toBeNull();
    expect(res.conditions.map((c) => c.text)).toEqual(['Статус: Работает']);
    expect(res.overflow.map((c) => c.text)).toEqual([
      'Подразделение: Группа BIM',
      'Должность: ГИП',
    ]);
  });

  it('для сложного дерева без сохранённого вида выставляет complexAnonymous', () => {
    const res = resolveToolbarChips({
      toolbar: { filters: {} },
      activeDefs: [],
      workspace: {
        activeViewId: null,
        activeBuiltinId: null,
        views: [],
        hasComplexTree: true,
        actorLabels: {},
      },
    });
    expect(res.complexAnonymous).toBe(true);
    expect(res.named).toBeNull();
  });

  it('для локального useListToolbar (без workspace) показывает название activePresetId (#1873)', () => {
    const res = resolveToolbarChips({
      toolbar: {
        filters: { status: 'active', department: 'd1' },
        activePresetId: 'local-1',
        presets: [{ id: 'local-1', name: 'Мой локальный фильтр', state: { status: 'active' } }],
      },
      activeDefs: DEFS.slice(0, 2),
      maxConditionChips: 2,
    });
    expect(res.named).toEqual({
      label: 'Мой локальный фильтр',
      title: 'Мой локальный фильтр (Статус: Работает, Подразделение: Группа BIM)',
      isComplex: false,
    });
  });
});
