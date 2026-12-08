import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FolderIndicatorDef, NodeKind } from '@nodus/contracts';

import { ProjectFoldersService } from './project-folders.service.js';

const PROJ_ID = '10000000-0000-4000-8000-000000000001';
const NODE_ID = '20000000-0000-4000-8000-000000000001';
const KIND_ID = '30000000-0000-4000-8000-000000000001';
const IND_ID = '40000000-0000-4000-8000-000000000001';
const USER = { id: '50000000-0000-4000-8000-000000000001', permissions: [] } as unknown as AuthUser;

const IND: FolderIndicatorDef = {
  id: IND_ID,
  kind: 'summary',
  name: 'Задач',
  showInTree: true,
  source: { kind: 'folder_tasks', typeIds: [] },
  where: [],
  aggregate: { fn: 'count' },
};

const KIND = { id: KIND_ID, name: 'Папка', indicators: [IND], actions: [] } as unknown as NodeKind;

describe('ProjectFoldersService — показатели в списке папок (#865)', () => {
  it('строит SQL-описания показателей, гидрирует значения и возвращает indicatorValues в DTO', async () => {
    const hydrated = new Map([
      [NODE_ID, { [IND_ID]: { kind: 'summary_number' as const, v: 3, total: 3 } }],
    ]);
    const service = new ProjectFoldersService(
      {
        page: vi.fn(async () => ({ ids: [NODE_ID], sortValues: [3] })),
        rowsByIds: vi.fn(async () => [
          {
            id: NODE_ID,
            projectId: PROJ_ID,
            parentId: null,
            kindId: KIND_ID,
            name: 'Раздел 1',
            code: 'КР',
            customFields: {},
            indicatorValues: { [IND_ID]: { kind: 'summary_number', v: 3, total: 3 } },
            createdAt: new Date('2026-12-01T10:00:00Z'),
          },
        ]),
        groups: vi.fn(async () => []),
        totals: vi.fn(async () => []),
      } as never,
      { assertVisible: vi.fn(async () => undefined) } as never,
      { definitions: vi.fn(async () => []) } as never,
      { list: vi.fn(async () => [KIND]) } as never,
      {
        hiddenIndicatorIds: vi.fn(async () => new Set<string>()),
        hydrateMany: vi.fn(async () => hydrated),
      } as never,
    );

    const res = await service.list(USER, PROJ_ID, {
      limit: 20,
      sort: [{ field: `ind.${IND_ID}`, dir: 'desc' }],
    });

    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.indicatorValues).toEqual({
      [IND_ID]: { kind: 'summary_number', v: 3, total: 3 },
    });
  });

  it('гидрирует customFieldRefs включая currencyId для денежных атрибутов папки (#469)', async () => {
    const CUR_ID = '60000000-0000-4000-8000-000000000001';
    const FIELD_MONEY = '60000000-0000-4000-8000-000000000002';
    const curRef = { id: CUR_ID, kind: 'dictionary_item' as const, label: 'BYN' };
    const service = new ProjectFoldersService(
      {
        page: vi.fn(async () => ({ ids: [NODE_ID], sortValues: [null] })),
        rowsByIds: vi.fn(async () => [
          {
            id: NODE_ID,
            projectId: PROJ_ID,
            parentId: null,
            kindId: KIND_ID,
            name: 'Комплект',
            code: null,
            customFields: { [FIELD_MONEY]: { amount: 1500, currencyId: CUR_ID } },
            indicatorValues: {},
            createdAt: new Date('2026-12-01T10:00:00Z'),
          },
        ]),
        groups: vi.fn(async () => []),
        totals: vi.fn(async () => []),
      } as never,
      { assertVisible: vi.fn(async () => undefined) } as never,
      {
        definitions: vi.fn(async () => []),
        refsMany: vi.fn(async () => [curRef]),
      } as never,
      { list: vi.fn(async () => [KIND]) } as never,
    );

    const res = await service.list(USER, PROJ_ID, { limit: 20 });
    expect(res.items[0]?.customFieldRefs).toEqual([curRef]);
  });
});
