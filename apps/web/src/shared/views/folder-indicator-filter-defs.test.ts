import { describe, expect, it } from 'vitest';
import type { FolderIndicatorDef, FolderListItem, NodeKind } from '@nodus/contracts';

import {
  indicatorFilterKind,
  makeFolderIndicatorFilterDefs,
} from './folder-indicator-filter-defs.js';
import {
  isPersistableFilterField,
  sanitizeSavedViewExt,
  splitAttributeFilter,
  splitViewFilter,
} from './list-ext/list-ext-predicates.js';
import { predicatesToFilterState } from './list-ext/predicates-to-filter-state.js';

const IND_STAGE: FolderIndicatorDef = {
  id: '10000000-0000-4000-8000-000000000001',
  kind: 'pointer',
  name: 'Текущий этап',
  showInTree: true,
  source: {
    kind: 'folder_tasks',
    typeIds: [],
    mode: 'active_or_issued',
    order: 'newest',
    extract: { kind: 'stage' },
  },
  where: [],
};

const IND_COUNT: FolderIndicatorDef = {
  id: '10000000-0000-4000-8000-000000000002',
  kind: 'summary',
  name: 'Всего задач',
  showInTree: false,
  source: { kind: 'folder_tasks', typeIds: [] },
  where: [],
  aggregate: { fn: 'count' },
};

const IND_ALL: FolderIndicatorDef = {
  id: '10000000-0000-4000-8000-000000000003',
  kind: 'summary',
  name: 'Все выданы',
  showInTree: false,
  source: { kind: 'folder_tasks', typeIds: [] },
  where: [],
  aggregate: { fn: 'all', match: [{ kind: 'result_issued' }] },
};

const KINDS = [{ id: 'k1', indicators: [IND_STAGE, IND_COUNT, IND_ALL] }] as unknown as NodeKind[];

const INDICATORS = [IND_STAGE, IND_COUNT, IND_ALL];

describe('Фильтры по показателям типа папки ind.<uuid> (#865)', () => {
  it('строит поля панели фильтров с правильными типами и клиентским match', () => {
    expect(indicatorFilterKind(IND_STAGE, [])).toBe('text');
    expect(indicatorFilterKind(IND_COUNT, [])).toBe('numeric');
    expect(indicatorFilterKind(IND_ALL, [])).toBe('boolean');

    const defs = makeFolderIndicatorFilterDefs(KINDS, []);
    expect(defs.map((d) => [d.id, d.type])).toEqual([
      [`ind.${IND_STAGE.id}`, 'text'],
      [`ind.${IND_COUNT.id}`, 'numberRange'],
      [`ind.${IND_ALL.id}`, 'select'],
    ]);

    const folder = {
      id: 'n1',
      indicatorValues: {
        [IND_STAGE.id]: {
          kind: 'pointer_task',
          v: 's1',
          taskId: 't1',
          taskNumber: 7,
          taskTitle: 'Выпуск',
          stageName: 'В работе',
        },
        [IND_COUNT.id]: { kind: 'summary_number', v: 4 },
        [IND_ALL.id]: { kind: 'summary_bool', v: true },
      },
    } as unknown as FolderListItem;

    expect(defs[0]!.match(folder, 'работе')).toBe(true);
    expect(defs[0]!.match(folder, 'закрыт')).toBe(false);
    expect(defs[1]!.match(folder, { from: 2, to: 5 })).toBe(true);
    expect(defs[1]!.match(folder, { from: 5 })).toBe(false);
    expect(defs[2]!.booleanValue).toBe(true);
    expect(defs[2]!.match(folder, 'true')).toBe(true);
    expect(defs[2]!.match(folder, 'false')).toBe(false);
  });

  it('переводит фильтры по показателям в серверные предикаты и восстанавливает их без потерь', () => {
    const keyStage = `ind.${IND_STAGE.id}` as const;
    const keyCount = `ind.${IND_COUNT.id}` as const;
    const keyAll = `ind.${IND_ALL.id}` as const;

    expect(isPersistableFilterField(keyCount)).toBe(true);

    const state = {
      [keyStage]: 'В работе',
      [keyCount]: { from: 1, to: 10 },
      [keyAll]: 'false',
    };
    const split = splitAttributeFilter(state, [], INDICATORS);
    expect(split.serverFieldIds.has(keyStage)).toBe(true);
    expect(split.serverFieldIds.has(keyCount)).toBe(true);
    expect(split.serverFieldIds.has(keyAll)).toBe(true);
    expect(split.predicates).toEqual([
      { kind: 'field', field: keyStage, op: 'contains', value: 'В работе' },
      { kind: 'field', field: keyCount, op: 'gte', value: 1 },
      { kind: 'field', field: keyCount, op: 'lte', value: 10 },
      { kind: 'field', field: keyAll, op: 'eq', value: false },
    ]);

    const restored = predicatesToFilterState(split.predicates);
    expect(restored).toEqual(state);

    const { panel, base } = splitViewFilter(split.predicates, [], INDICATORS);
    expect(panel).toHaveLength(4);
    expect(base).toHaveLength(0);
  });

  it('вычищает удалённые показатели при санитизации сохранённого вида', () => {
    const deletedKey = 'ind.99999999-0000-4000-8000-000000000009' as const;
    const cleaned = sanitizeSavedViewExt(
      {
        filter: [
          { kind: 'field', field: deletedKey, op: 'eq', value: 1 },
          { kind: 'field', field: `ind.${IND_COUNT.id}`, op: 'gte', value: 2 },
        ],
        sort: [{ field: deletedKey, dir: 'asc' }],
        group: { field: deletedKey },
        totals: [{ fn: 'sum', field: deletedKey }],
      },
      [],
      INDICATORS,
    );
    expect(cleaned.filter).toHaveLength(1);
    expect(cleaned.sort).toHaveLength(0);
    expect(cleaned.group).toBeUndefined();
    expect(cleaned.totals).toHaveLength(0);
  });
});
