import { describe, expect, it } from 'vitest';

import { predicatePasses, type ConditionRow, type ConditionStageIndex } from './condition-logic.js';

const IND_BOOL = '10000000-0000-4000-8000-000000000001';
const IND_NUM = '10000000-0000-4000-8000-000000000002';
const IND_STAGE = '10000000-0000-4000-8000-000000000003';
const STAGE_DONE = '20000000-0000-4000-8000-000000000001';

const emptyIndex: ConditionStageIndex = { stages: new Map() };
const emptyDefs = new Map();

describe('condition-logic: предикаты по показателям папки ind.<uuid> (#865)', () => {
  const folderRow: ConditionRow = {
    kind: 'node',
    id: 'n-1',
    name: 'Папка 1',
    typeId: 'k-1',
    stageId: null,
    values: {},
    indicatorValues: {
      [IND_BOOL]: { v: true },
      [IND_NUM]: { v: 5 },
      [IND_STAGE]: { v: STAGE_DONE },
    },
  };

  it('поддерживает filled/not_filled, eq/ne, gte/lt и in_any по indicatorValues папки', () => {
    expect(
      predicatePasses(
        folderRow,
        { kind: 'field', field: `ind.${IND_BOOL}`, op: 'eq', value: true },
        emptyIndex,
        emptyDefs,
      ),
    ).toBe(true);
    expect(
      predicatePasses(
        folderRow,
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'gte', value: 5 },
        emptyIndex,
        emptyDefs,
      ),
    ).toBe(true);
    expect(
      predicatePasses(
        folderRow,
        { kind: 'field', field: `ind.${IND_NUM}`, op: 'lt', value: 3 },
        emptyIndex,
        emptyDefs,
      ),
    ).toBe(false);
    expect(
      predicatePasses(
        folderRow,
        { kind: 'field', field: `ind.${IND_STAGE}`, op: 'in_any', value: [STAGE_DONE] },
        emptyIndex,
        emptyDefs,
      ),
    ).toBe(true);
    expect(
      predicatePasses(
        { ...folderRow, indicatorValues: { [IND_BOOL]: null } },
        { kind: 'field', field: `ind.${IND_BOOL}`, op: 'not_filled' },
        emptyIndex,
        emptyDefs,
      ),
    ).toBe(true);
  });
});
