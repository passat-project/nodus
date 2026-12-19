import { describe, expect, it } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { stripSimpleTypeEqRule } from './task-type-filter.js';

const TYPE_A = '10000000-0000-4000-8000-000000000001';
const TYPE_B = '10000000-0000-4000-8000-000000000002';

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
