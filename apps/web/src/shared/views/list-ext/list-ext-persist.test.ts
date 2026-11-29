import { describe, expect, it } from 'vitest';
import type { ConditionPredicate, CustomFieldDefinition } from '@nodus/contracts';

import {
  isPersistableFilterField,
  persistablePredicates,
  splitViewFilter,
} from './list-ext-predicates.js';
import { predicatesToFilterState } from './predicates-to-filter-state.js';

const CF = '00000000-0000-4000-8000-0000000000f1';
const TYPE = '00000000-0000-4000-8000-0000000000a1';
const STAGE = '00000000-0000-4000-8000-0000000000b1';
const definitions = [
  { id: CF, name: 'Часы', type: 'number', settings: {}, bindings: null },
] as unknown as CustomFieldDefinition[];

describe('что вкладка-список сохраняет (#1076)', () => {
  it('атрибуты, стадия и состояние сохраняются; ответственный — нет', () => {
    expect(isPersistableFilterField(`cf.${CF}`)).toBe(true);
    expect(isPersistableFilterField('stage')).toBe(true);
    expect(isPersistableFilterField('systemState')).toBe(true);
    expect(isPersistableFilterField('assignee')).toBe(false);
    const predicates = persistablePredicates(
      { stage: STAGE, systemState: 'active', assignee: 'u1' },
      definitions,
    );
    expect(predicates).toEqual([
      { kind: 'stage_is', stageId: STAGE },
      { kind: 'system_state', state: 'active' },
    ]);
  });

  it('условия, которых панель не выразит, остаются базой — без потерь и дублей', () => {
    const MONEY = '00000000-0000-4000-8000-0000000000f2';
    const defs = [
      ...definitions,
      { id: MONEY, name: 'Сумма', type: 'money', settings: {}, bindings: null },
    ] as unknown as CustomFieldDefinition[];
    const saved: ConditionPredicate[] = [
      { kind: 'type_is', typeId: TYPE },
      { kind: 'stage_is', stageId: STAGE },
      { kind: 'field', field: `cf.${MONEY}`, op: 'gte', value: { amount: 100, currencyId: 'BYN' } },
      { kind: 'field', field: `cf.${CF}`, op: 'ne', value: 3 },
    ] as ConditionPredicate[];
    const { panel, base } = splitViewFilter(saved, defs);
    const keys = (list: readonly ConditionPredicate[]) => list.map((p) => JSON.stringify(p)).sort();
    // Ничего не потеряно и не задвоено.
    expect(keys([...panel, ...base])).toEqual(keys(saved));
    // Статус панель выражает; тип, деньги и «не равно» — нет.
    expect(panel).toContainEqual({ kind: 'stage_is', stageId: STAGE });
    expect(base).toContainEqual({ kind: 'type_is', typeId: TYPE });
    expect(base).toContainEqual(saved[2]);
    expect(base).toContainEqual(saved[3]);
    // Панель, открытая из `panel`, возвращает ровно его.
    expect(keys(persistablePredicates(predicatesToFilterState(panel), defs))).toEqual(keys(panel));
  });
});
