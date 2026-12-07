import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import type { FolderPredicateRow } from '../../workflows/ports/folder-workflow-bridge.port.js';
import { evalFieldAggregate } from './folder-indicator-aggregate.js';

const CF_NUM = '50000000-0000-4000-8000-000000000002';
const CF_MONEY = '50000000-0000-4000-8000-000000000003';
const CF_DATE = '50000000-0000-4000-8000-000000000004';
const CUR_BYN = '80000000-0000-4000-8000-000000000001';
const CUR_USD = '80000000-0000-4000-8000-000000000002';

const defs = new Map<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>([
  [CF_NUM, { id: CF_NUM, type: 'number', settings: {} }],
  [CF_MONEY, { id: CF_MONEY, type: 'money', settings: {} }],
  [CF_DATE, { id: CF_DATE, type: 'date', settings: {} }],
]);

function makeRow(id: string, values: Record<string, unknown>): FolderPredicateRow {
  return {
    kind: 'task',
    id,
    name: `Задача ${id}`,
    typeId: null,
    stageId: null,
    values,
  };
}

describe('evalFieldAggregate (#865)', () => {
  it('считает sum/min/max по числам и возвращает null на пустой выборке', () => {
    const rows = [makeRow('1', { [CF_NUM]: 10 }), makeRow('2', { [CF_NUM]: 25 })];
    expect(evalFieldAggregate('sum', `cf.${CF_NUM}`, rows, defs)).toEqual({
      kind: 'summary_number',
      v: 35,
      total: 2,
    });
    expect(evalFieldAggregate('min', `cf.${CF_NUM}`, rows, defs)).toEqual({
      kind: 'summary_number',
      v: 10,
      total: 2,
    });
    expect(evalFieldAggregate('max', `cf.${CF_NUM}`, rows, defs)).toEqual({
      kind: 'summary_number',
      v: 25,
      total: 2,
    });
    expect(evalFieldAggregate('sum', `cf.${CF_NUM}`, [], defs)).toEqual({
      kind: 'summary_number',
      v: null,
    });
  });

  it('считает деньги в одной валюте и возвращает null при смешении валют', () => {
    const same = [
      makeRow('1', { [CF_MONEY]: { amount: 100, currencyId: CUR_BYN } }),
      makeRow('2', { [CF_MONEY]: { amount: 50, currencyId: CUR_BYN } }),
    ];
    expect(evalFieldAggregate('sum', `cf.${CF_MONEY}`, same, defs)).toEqual({
      kind: 'summary_value',
      v: { amount: 150, currencyId: CUR_BYN },
    });
    expect(evalFieldAggregate('min', `cf.${CF_MONEY}`, same, defs)).toEqual({
      kind: 'summary_value',
      v: { amount: 50, currencyId: CUR_BYN },
    });
    const mixed = [same[0]!, makeRow('3', { [CF_MONEY]: { amount: 10, currencyId: CUR_USD } })];
    expect(evalFieldAggregate('sum', `cf.${CF_MONEY}`, mixed, defs)).toEqual({
      kind: 'summary_value',
      v: null,
    });
  });

  it('считает min/max по датам и возвращает null для sum по дате', () => {
    const rows = [
      makeRow('1', { [CF_DATE]: '2026-12-10' }),
      makeRow('2', { [CF_DATE]: '2026-11-05' }),
    ];
    expect(evalFieldAggregate('min', `cf.${CF_DATE}`, rows, defs)).toEqual({
      kind: 'summary_value',
      v: '2026-11-05',
    });
    expect(evalFieldAggregate('max', `cf.${CF_DATE}`, rows, defs)).toEqual({
      kind: 'summary_value',
      v: '2026-12-10',
    });
    expect(evalFieldAggregate('sum', `cf.${CF_DATE}`, rows, defs)).toEqual({
      kind: 'summary_value',
      v: null,
    });
  });
});
