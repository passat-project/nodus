import { describe, expect, it } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import {
  filterTreeHasCustomFieldRule,
  filterTreeHasRuleField,
  sanitizePickerFilterTree,
} from './filter-tree-sanitize.js';

describe('sanitizePickerFilterTree (#1749)', () => {
  it('вырезает правила с удалёнными cf.* и пустые вложенные группы, оставляя живые и системные', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'archived', op: 'eq', value: false },
        { kind: 'rule', field: 'cf.live-1', op: 'eq', value: 'x' },
        { kind: 'rule', field: 'cf.deleted-1', op: 'eq', value: 'y' },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'cf.deleted-2', op: 'not_empty' }],
        },
        {
          kind: 'group',
          logic: 'or',
          items: [
            { kind: 'rule', field: 'cf.deleted-3', op: 'not_empty' },
            { kind: 'rule', field: 'cf.live-2', op: 'eq', value: 'z' },
          ],
        },
      ],
    };

    const cleaned = sanitizePickerFilterTree(tree, new Set(['live-1', 'live-2']));
    expect(cleaned).toEqual({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'archived', op: 'eq', value: false },
        { kind: 'rule', field: 'cf.live-1', op: 'eq', value: 'x' },
        {
          kind: 'group',
          logic: 'or',
          items: [{ kind: 'rule', field: 'cf.live-2', op: 'eq', value: 'z' }],
        },
      ],
    });
  });

  it('возвращает null, если после вырезания удалённых cf.* не осталось правил', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'cf.gone', op: 'not_empty' }],
    };
    expect(sanitizePickerFilterTree(tree, new Set(['other']))).toBeNull();
  });

  it('возвращает дерево без изменений, пока реестр определений ещё не загружен (liveFieldIds === null)', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'cf.any', op: 'not_empty' }],
    };
    expect(sanitizePickerFilterTree(tree, null)).toBe(tree);
  });

  it('filterTreeHasRuleField и filterTreeHasCustomFieldRule ищут на обоих уровнях дерева', () => {
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'group',
          logic: 'or',
          items: [
            { kind: 'rule', field: 'status', op: 'eq', value: 'fired' },
            { kind: 'rule', field: 'cf.a', op: 'not_empty' },
          ],
        },
      ],
    };
    expect(filterTreeHasRuleField(tree, 'status')).toBe(true);
    expect(filterTreeHasRuleField(tree, 'archived')).toBe(false);
    expect(filterTreeHasCustomFieldRule(tree)).toBe(true);
    expect(filterTreeHasCustomFieldRule(null)).toBe(false);
  });
});
