import { describe, expect, it } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE, type FilterGroup } from '@nodus/contracts';

import {
  CLOSED_SLICE_FIELD_ID,
  buildClosedSliceTree,
  extractClosedSliceDays,
  filterStateToFilterTree,
  filterTreeToFilterState,
  isComplexFilterTree,
  isFilterTreeWithinUrlLimit,
  splitClosedSliceAndMainTree,
} from './filter-tree-codec.js';
import type { FilterFieldDef } from './list-filters.js';

const defs: FilterFieldDef<unknown>[] = [
  { id: 'stage', label: 'Стадия', type: 'select', match: () => true },
  { id: 'assignee', label: 'Ответственный', type: 'person', match: () => true },
  { id: 'title', label: 'Название', type: 'text', match: () => true },
  { id: 'deadline', label: 'Срок', type: 'dateRange', match: () => true },
  { id: CLOSED_SLICE_FIELD_ID, label: 'Завершённые', type: 'select', match: () => true },
];

describe('filter-tree-codec (#1319)', () => {
  it('распознаёт встроенный срез завершённых за 14 дней как несложное дерево', () => {
    expect(extractClosedSliceDays(BUILTIN_TASK_RECENT_14D_TREE)).toBe(14);
    expect(isComplexFilterTree(BUILTIN_TASK_RECENT_14D_TREE)).toBe(false);
    expect(filterTreeToFilterState(BUILTIN_TASK_RECENT_14D_TREE)).toEqual({
      [CLOSED_SLICE_FIELD_ID]: '14',
    });
  });

  it('считает корневое OR (кроме recent_14d) и вложенные группы сложными', () => {
    const orTree: FilterGroup = {
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'rule', field: 'priority', op: 'eq', value: 'high' },
        { kind: 'rule', field: 'priority', op: 'eq', value: 'urgent' },
      ],
    };
    const nestedTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'stage', op: 'eq', value: 'st-1' },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } }],
        },
      ],
    };
    expect(isComplexFilterTree(orTree)).toBe(true);
    expect(isComplexFilterTree(nestedTree)).toBe(true);
  });

  it('выполняет round-trip для условий быстрого поповера и ActorToken', () => {
    const state = {
      stage: 'st-1',
      assignee: {
        __cond: true as const,
        op: 'in' as const,
        value: [
          { kind: 'me' as const },
          { kind: 'department' as const, id: 'd-1', includeSubdepartments: true },
        ],
      },
      deadline: {
        __cond: true as const,
        op: 'date_relative' as const,
        value: { preset: 'this_week' as const },
      },
      title: { __cond: true as const, op: 'empty' as const },
    };
    const tree = filterStateToFilterTree(state, defs);
    expect(tree?.logic).toBe('and');
    expect(tree?.items).toHaveLength(4);

    const restored = filterTreeToFilterState(tree);
    expect(restored.stage).toBe('st-1');
    expect(restored.title).toEqual({ __cond: true, op: 'empty' });
    expect(restored.deadline).toEqual({
      __cond: true,
      op: 'date_relative',
      value: { preset: 'this_week' },
    });
  });

  it('разделяет closedSlice и основные правила без 3-го уровня вложенности', () => {
    const { closedSliceDays, mainTree } = splitClosedSliceAndMainTree(
      { [CLOSED_SLICE_FIELD_ID]: '30', stage: 'st-1' },
      defs,
    );
    expect(closedSliceDays).toBe(30);
    expect(mainTree).toEqual({
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'stage', op: 'eq', value: 'st-1' }],
    });
    expect(extractClosedSliceDays(buildClosedSliceTree(30))).toBe(30);
  });

  it('приводит поля с booleanValue к boolean в FilterGroup и обратно к строке для UI', () => {
    const boolDefs: FilterFieldDef<unknown>[] = [
      { id: 'archived', label: 'Архив', type: 'select', booleanValue: true, match: () => true },
      { id: 'repeating', label: 'Повтор', type: 'select', booleanValue: true, match: () => true },
    ];
    const tree = filterStateToFilterTree(
      { archived: 'true', repeating: { __cond: true, op: 'ne', value: 'false' } },
      boolDefs,
    );
    expect(tree).toEqual({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'archived', op: 'eq', value: true },
        { kind: 'rule', field: 'repeating', op: 'ne', value: false },
      ],
    });
    expect(filterTreeToFilterState(tree)).toEqual({
      archived: 'true',
      repeating: { __cond: true, op: 'ne', value: 'false' },
    });
  });

  it('контролирует лимит GET URL 4096 UTF-8 байт', () => {
    expect(isFilterTreeWithinUrlLimit(BUILTIN_TASK_RECENT_14D_TREE)).toBe(true);
    const huge: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: Array.from({ length: 20 }, (_, i) => ({
        kind: 'rule' as const,
        field: `cf.${i}`,
        op: 'contains' as const,
        value: 'Я'.repeat(120),
      })),
    };
    expect(isFilterTreeWithinUrlLimit(huge)).toBe(false);
  });

  it('сохраняет и восстанавливает toggle-слои только при includeToggles: true', () => {
    const toggleDefs: FilterFieldDef<unknown>[] = [
      { id: 'layerVacations', label: 'Отпуска', type: 'toggle', match: () => true },
    ];
    expect(filterStateToFilterTree({ layerVacations: 'hide' }, toggleDefs)).toBeNull();
    const saved = filterStateToFilterTree({ layerVacations: 'hide' }, toggleDefs, {
      includeToggles: true,
    });
    expect(saved).toEqual({
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'layerVacations', op: 'eq', value: 'hide' }],
    });
    expect(filterTreeToFilterState(saved)).toEqual({ layerVacations: 'hide' });
  });
});
