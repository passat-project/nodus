import { describe, expect, it } from 'vitest';
import type { ConditionPredicate, CustomFieldDefinition } from '@nodus/contracts';

import {
  isPersistableFilterField,
  persistablePredicates,
  viewBasePredicates,
} from './list-ext-predicates.js';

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

  it('база вида — только то, чего нет в панели: без дублей при сохранении', () => {
    const saved: ConditionPredicate[] = [
      { kind: 'type_is', typeId: TYPE },
      { kind: 'stage_is', stageId: STAGE },
      { kind: 'field', field: `cf.${CF}`, op: 'filled' },
    ];
    expect(viewBasePredicates(saved)).toEqual([{ kind: 'type_is', typeId: TYPE }]);
  });
});
