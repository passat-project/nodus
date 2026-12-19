import { describe, expect, it } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_TREE, type FilterGroup } from '@nodus/contracts';

import { resolveAllTypesStagesParams, stripSimpleTypeEqRule } from './task-type-filter.js';

const TYPE_A = '10000000-0000-4000-8000-000000000001';
const TYPE_B = '10000000-0000-4000-8000-000000000002';
const VIEW_ID = '20000000-0000-4000-8000-000000000001';

describe('stripSimpleTypeEqRule (#1689)', () => {
  it('возвращает null, если дерево состояло только из type eq <выбранный>', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'type', op: 'eq', value: TYPE_A }],
    };
    expect(stripSimpleTypeEqRule(tree, TYPE_A)).toBeNull();
  });

  it('убирает только type eq <выбранный> и сохраняет остальные условия', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_A },
        { kind: 'rule', field: 'priority', op: 'eq', value: 'high' },
      ],
    };
    expect(stripSimpleTypeEqRule(tree, TYPE_A)).toEqual({
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'priority', op: 'eq', value: 'high' }],
    });
  });

  it('не трогает другие операторы (ne/in) и другой typeId', () => {
    const treeNe: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'type', op: 'ne', value: TYPE_A }],
    };
    expect(stripSimpleTypeEqRule(treeNe, TYPE_A)).toBe(treeNe);

    const treeOther: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'type', op: 'eq', value: TYPE_B }],
    };
    expect(stripSimpleTypeEqRule(treeOther, TYPE_A)).toBe(treeOther);
  });

  it('не трогает сложные деревья (OR или вложенные группы)', () => {
    const orTree: FilterGroup = {
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_A },
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_B },
      ],
    };
    expect(stripSimpleTypeEqRule(orTree, TYPE_A)).toBe(orTree);

    const nestedTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_A },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'priority', op: 'eq', value: 'high' }],
        },
      ],
    };
    expect(stripSimpleTypeEqRule(nestedTree, TYPE_A)).toBe(nestedTree);
  });
});

describe('resolveAllTypesStagesParams (#1689)', () => {
  it('нормализует срез 14 дн. в BUILTIN_TASK_RECENT_14D_TREE, чтобы не дублировать запрос', () => {
    const result = resolveAllTypesStagesParams({
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'type', op: 'eq', value: TYPE_A }],
      },
      viewId: undefined,
      closedSliceDays: 14,
      filterTypeId: TYPE_A,
      hasComplexTree: false,
    });
    expect(result).toEqual({
      filterTree: BUILTIN_TASK_RECENT_14D_TREE,
      viewId: undefined,
      recentClosedDays: undefined,
    });
  });

  it('сбрасывает viewId, если правило type eq снято из сохранённого вида', () => {
    const result = resolveAllTypesStagesParams({
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [
          { kind: 'rule', field: 'type', op: 'eq', value: TYPE_A },
          { kind: 'rule', field: 'priority', op: 'eq', value: 'high' },
        ],
      },
      viewId: VIEW_ID,
      closedSliceDays: 14,
      filterTypeId: TYPE_A,
      hasComplexTree: false,
    });
    expect(result).toEqual({
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'priority', op: 'eq', value: 'high' }],
      },
      viewId: undefined,
      recentClosedDays: 14,
    });
  });

  it('сохраняет viewId и дерево, если правило type eq не снималось (сложный фильтр или ne)', () => {
    const neTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'type', op: 'ne', value: TYPE_A }],
    };
    expect(
      resolveAllTypesStagesParams({
        filterTree: neTree,
        viewId: VIEW_ID,
        closedSliceDays: null,
        filterTypeId: undefined,
        hasComplexTree: false,
      }),
    ).toEqual({
      filterTree: neTree,
      viewId: VIEW_ID,
      recentClosedDays: undefined,
    });

    const orTree: FilterGroup = {
      kind: 'group',
      logic: 'or',
      items: [
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_A },
        { kind: 'rule', field: 'type', op: 'eq', value: TYPE_B },
      ],
    };
    expect(
      resolveAllTypesStagesParams({
        filterTree: orTree,
        viewId: VIEW_ID,
        closedSliceDays: null,
        filterTypeId: TYPE_A,
        hasComplexTree: true,
      }),
    ).toEqual({
      filterTree: orTree,
      viewId: VIEW_ID,
      recentClosedDays: undefined,
    });
  });
});
