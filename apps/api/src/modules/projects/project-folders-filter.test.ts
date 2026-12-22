import { describe, expect, it, vi } from 'vitest';
import {
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  Permission,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef, ListIndicatorDef } from '../../core/lists/list-ext-sql.js';
import { FolderListExportSource } from './ports/folder-list-export-source.provider.js';
import { ProjectFoldersService } from './project-folders.service.js';
import { folderFilterSqlSpec } from './project-filter-sql.js';

function textOf(sql: Prisma.Sql): string {
  return sql.strings.join('?');
}

const U1 = '00000000-0000-4000-8000-000000000001';
const P1 = '10000000-0000-4000-8000-000000000001';
const CF1 = '50000000-0000-4000-8000-000000000001';
const IND1 = '60000000-0000-4000-8000-000000000001';
const KIND1 = '70000000-0000-4000-8000-000000000001';
const VIEW1 = '80000000-0000-4000-8000-000000000001';

const USER: AuthUser = {
  id: U1,
  email: 'u@nodus.by',
  displayName: 'User',
  permissions: [],
};

describe('folderFilterSqlSpec + ProjectFoldersService + FolderListExportSource (#1319)', () => {
  it('folderFilterSqlSpec поддерживает name/kind/createdAt/project (#1749), cf.*, ind.*, ancestor.*', () => {
    const cfDefs = new Map<string, ListCfDef>([[CF1, { id: CF1, type: 'text', settings: {} }]]);
    const indDefs = new Map<string, ListIndicatorDef>([[IND1, { id: IND1, valueKind: 'numeric' }]]);
    const spec = folderFilterSqlSpec(cfDefs, indDefs, new Set([KIND1]));
    expect(Object.keys(spec.fields).sort()).toEqual(
      [...LIST_SYSTEM_FIELDS_BY_ENTITY.folder, 'project'].sort(),
    );

    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'name', op: 'contains', value: 'КР' },
        { kind: 'rule', field: 'kind', op: 'eq', value: KIND1 },
        { kind: 'rule', field: 'project', op: 'eq', value: P1 },
        { kind: 'rule', field: `cf.${CF1}`, op: 'not_empty' },
        { kind: 'rule', field: `ind.${IND1}`, op: 'gt', value: 2 },
        { kind: 'rule', field: `ancestor.${KIND1}`, op: 'eq', value: P1 },
      ],
    };
    const text = textOf(filterTreeSql(tree, spec));
    expect(text).toContain('n.name ILIKE');
    expect(text).toContain('n.kind_id = ?::uuid');
    expect(text).toContain('n.project_id = ?::uuid');
    expect(text).toContain('n.custom_fields');
    expect(text).toContain('n.indicator_values');
    expect(text).toContain('t.ancestor_map');
  });

  it('ProjectFoldersService.list и FolderListExportSource применяют filterTree и viewId', async () => {
    const pageMock = vi
      .fn()
      .mockResolvedValue({ ids: [], sortValues: [], ancestorsById: new Map() });
    const savedViews = {
      resolveFilterTree: vi.fn().mockResolvedValue({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'kind', op: 'eq', value: KIND1 }],
      } satisfies FilterGroup),
    };
    const service = new ProjectFoldersService(
      {
        page: pageMock,
        rowsByIds: vi.fn().mockResolvedValue([]),
        groups: vi.fn(),
        totals: vi.fn(),
      } as never,
      { assertVisible: vi.fn().mockResolvedValue(undefined) } as never,
      { definitions: vi.fn().mockResolvedValue([]) } as never,
      {
        list: vi
          .fn()
          .mockResolvedValue([{ id: KIND1, name: 'Папка', indicators: [], actions: [] }]),
      } as never,
      undefined,
      savedViews as never,
    );

    await service.list(USER, P1, {
      limit: 20,
      viewId: VIEW1,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'name', op: 'contains', value: 'АР' }],
      },
    });
    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW1, 'folder', USER, {
      projectId: P1,
    });
    const passedFilter = pageMock.mock.calls[0]![5] as Prisma.Sql;
    expect(textOf(passedFilter)).toContain('n.kind_id = ?::uuid');
    expect(textOf(passedFilter)).toContain('n.name ILIKE');

    const countMock = vi.fn().mockResolvedValue(1);
    const exportSource = new FolderListExportSource(
      { count: countMock } as never,
      { list: vi.fn().mockResolvedValue([]) } as never,
      { findById: vi.fn().mockResolvedValue({ id: P1, visibility: 'open' }) } as never,
      { hasRow: vi.fn().mockResolvedValue(true) } as never,
      { definitions: vi.fn().mockResolvedValue([]) } as never,
    );
    const adminUser = { ...USER, permissions: [Permission.PROJECT_VIEW_SECRET] };
    await exportSource.count(adminUser, {
      entity: 'folder',
      scope: { kind: 'project', projectId: P1 },
      filter: [],
      sort: [],
      filterTrees: [
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'name', op: 'eq', value: 'Том 1' }],
        },
      ],
    });
    const exportFilter = countMock.mock.calls[0]![1] as Prisma.Sql;
    expect(textOf(exportFilter)).toContain('n.name = ?::text');
  });
});
