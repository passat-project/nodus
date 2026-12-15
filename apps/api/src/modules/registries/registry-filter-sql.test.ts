import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  type AuthUser,
  type CustomFieldDefinition,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { filterTreeSql } from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef } from '../../core/lists/list-ext-sql.js';
import type { ResolvedActorResult } from '../../core/ports/filter-actor-resolver.port.js';
import type { ListExportQuery } from '../views/list-export-source.port.js';
import { RegistryListExportSourceProvider } from './providers/registry-list-export-source.provider.js';
import { RegistriesRepository, type RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowsRepository } from './registry-rows.repository.js';
import { registryRowFilterSqlSpec } from './registry-rows.sql.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const U_ME = '00000000-0000-4000-8000-000000000001';
const DEPT_1 = '00000000-0000-4000-8000-000000000101';
const PROJ_1 = '00000000-0000-4000-8000-000000000201';
const NODE_1 = '00000000-0000-4000-8000-000000000202';
const TASK_1 = '00000000-0000-4000-8000-000000000203';
const LETTER_1 = '00000000-0000-4000-8000-000000000204';
const ROW_REF_1 = '00000000-0000-4000-8000-000000000205';
const VIEW_1 = '00000000-0000-4000-8000-000000000301';

const CF_PROJ = '00000000-0000-4000-8000-000000000401';
const CF_TASK = '00000000-0000-4000-8000-000000000402';
const CF_LETTER = '00000000-0000-4000-8000-000000000403';
const CF_NODE = '00000000-0000-4000-8000-000000000404';
const CF_ROW = '00000000-0000-4000-8000-000000000405';
const CF_DELETED = '00000000-0000-4000-8000-000000000499';

const defsList: CustomFieldDefinition[] = [
  { id: CF_PROJ, type: 'project', name: 'Проект', settings: {} } as CustomFieldDefinition,
  { id: CF_TASK, type: 'task', name: 'Задача', settings: {} } as CustomFieldDefinition,
  { id: CF_LETTER, type: 'letter', name: 'Письмо', settings: {} } as CustomFieldDefinition,
  { id: CF_NODE, type: 'node', name: 'Папка', settings: {} } as CustomFieldDefinition,
  { id: CF_ROW, type: 'registry_row', name: 'Строка', settings: {} } as CustomFieldDefinition,
];
const defsMap = new Map<string, ListCfDef>(defsList.map((d) => [d.id, d as ListCfDef]));

const resolved: ResolvedActorResult = {
  userIdsByToken: new Map([
    ['me', [U_ME]],
    [`dept:${DEPT_1}:1`, [U_ME]],
  ]),
  deptIdsByToken: new Map([[`dept:${DEPT_1}:1`, [DEPT_1]]]),
};

const user = { id: U_ME, permissions: [] } as unknown as AuthUser;

const registryRecord: RegistryRecord = {
  id: REG_ID,
  code: null,
  name: 'Тестовый реестр',
  description: null,
  icon: null,
  color: null,
  accessJson: {},
  formJson: { fields: [] },
  titleFieldId: null,
  appendOnly: false,
  customizedAt: null,
  catalogRevision: 0,
  archivedAt: null,
  createdBy: U_ME,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
};

describe('registryRowFilterSqlSpec и filterTree/viewId в реестрах (#1319)', () => {
  it('покрывает все системные поля LIST_SYSTEM_FIELDS_BY_ENTITY.registry_row и 5 ссылочных cf.*', () => {
    const spec = registryRowFilterSqlSpec(defsMap);
    for (const field of LIST_SYSTEM_FIELDS_BY_ENTITY.registry_row) {
      expect(spec.fields[field]).toBeDefined();
    }
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'createdAt', op: 'gte', value: '2026-12-01' },
        { kind: 'rule', field: 'author', op: 'eq', value: { kind: 'me' } },
        { kind: 'rule', field: 'project', op: 'eq', value: PROJ_1 },
        { kind: 'rule', field: 'folder', op: 'eq', value: NODE_1 },
        { kind: 'rule', field: 'task', op: 'eq', value: TASK_1 },
        { kind: 'rule', field: `cf.${CF_PROJ}`, op: 'eq', value: PROJ_1 },
        { kind: 'rule', field: `cf.${CF_TASK}`, op: 'in', value: [TASK_1] },
        { kind: 'rule', field: `cf.${CF_LETTER}`, op: 'eq', value: LETTER_1 },
        { kind: 'rule', field: `cf.${CF_NODE}`, op: 'eq', value: NODE_1 },
        { kind: 'rule', field: `cf.${CF_ROW}`, op: 'eq', value: ROW_REF_1 },
      ],
    };
    const sql = filterTreeSql(tree, spec, resolved);
    expect(sql.sql).toContain('r.created_at >=');
    expect(sql.sql).toContain('r.created_by = ANY(');
    expect(sql.sql).toContain('r.project_id =');
    expect(sql.sql).toContain('r.node_id =');
    expect(sql.sql).toContain('r.task_id =');
    expect(sql.sql).toContain('r.custom_fields @>');
    expect(sql.values).toContainEqual([U_ME]);
  });

  it('отклоняет удалённый cf.* в filterTree (422), но допускает в viewId', () => {
    const spec = registryRowFilterSqlSpec(defsMap);
    const bad: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_DELETED}`, op: 'eq', value: 'x' }],
    };
    try {
      filterTreeSql(bad, spec, resolved, new Date(), { tolerateUnknownCustomFields: false });
      expect.unreachable('expected 422');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(ErrorCode.LIST_FIELD_INVALID);
    }
    expect(
      filterTreeSql(bad, spec, resolved, new Date(), { tolerateUnknownCustomFields: true }).sql,
    ).toBe('(true)');
  });

  it('RegistryRowsQueryService.list резолвит viewId (с registryId) и filterTree + ActorToken', async () => {
    const registries = { findById: vi.fn(async () => registryRecord) };
    const rows = {
      page: vi.fn(async () => ({ ids: [], sortValues: [] })),
      findManyByIds: vi.fn(async () => []),
      groups: vi.fn(async () => null),
      totals: vi.fn(async () => null),
    };
    const access = {
      resolveActor: vi.fn(async () => ({
        userId: U_ME,
        departmentId: null,
        roleIds: [],
        canManage: false,
      })),
      viewerAccessFor: vi.fn(() => ({
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: true,
        canManage: false,
      })),
      resolveVisibilityFilter: vi.fn(async () => ({ hiddenProjectIds: [], hiddenTaskIds: [] })),
    };
    const hydrator = { hydrateMany: vi.fn(async () => []) };
    const cfRegistry = { definitions: vi.fn(async () => defsList) };
    const projects = { refsFor: vi.fn(async () => []) };
    const tasks = { visibleFor: vi.fn(async () => true) };
    const savedViews = {
      canView: vi.fn(),
      resolveFilterTree: vi.fn(async (): Promise<FilterGroup> => ({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: `cf.${CF_PROJ}`, op: 'eq', value: PROJ_1 }],
      })),
    };
    const actorResolver = { resolveTokens: vi.fn(async () => resolved) };

    const service = new RegistryRowsQueryService(
      registries as unknown as RegistriesRepository,
      rows as unknown as RegistryRowsRepository,
      access as unknown as RegistryAccessService,
      hydrator as unknown as RegistryRowsHydrator,
      cfRegistry as unknown as CustomFieldRegistry,
      projects as unknown as ProjectReader,
      tasks as unknown as TaskRefReader,
      undefined,
      undefined,
      savedViews,
      actorResolver,
    );

    await service.list(user, REG_ID, {
      limit: 50,
      viewId: VIEW_1,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'author', op: 'eq', value: { kind: 'me' } }],
      },
    });

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_1, 'registry_row', user, {
      registryId: REG_ID,
    });
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(rows.page).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('r.created_by = ANY('),
      }),
      [],
      undefined,
      50,
      expect.anything(),
    );
  });

  it('RegistryListExportSourceProvider применяет filterTrees и resolvedActors при подсчёте и выгрузке', async () => {
    const registries = { findById: vi.fn(async () => registryRecord) };
    const countWhere = vi.fn(async () => 4);
    const rowsRepo = {
      countWhere,
      page: vi.fn(async () => ({ ids: [], sortValues: [] })),
      findManyByIds: vi.fn(async () => []),
    };
    const access = {
      resolveActor: vi.fn(async () => ({
        userId: U_ME,
        departmentId: null,
        roleIds: [],
        canManage: false,
      })),
      viewerAccessFor: vi.fn(() => ({
        canView: true,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        canManage: false,
      })),
      resolveVisibilityFilter: vi.fn(async () => ({ hiddenProjectIds: [], hiddenTaskIds: [] })),
    };
    const hydrator = { hydrateMany: vi.fn(async () => []) };
    const cfRegistry = { definitions: vi.fn(async () => defsList) };

    const provider = new RegistryListExportSourceProvider(
      registries as unknown as RegistriesRepository,
      rowsRepo as unknown as RegistryRowsRepository,
      access as unknown as RegistryAccessService,
      hydrator as unknown as RegistryRowsHydrator,
      cfRegistry as unknown as CustomFieldRegistry,
    );

    const query: ListExportQuery = {
      entity: 'registry_row',
      scope: { kind: 'registry', registryId: REG_ID },
      filter: [],
      filterTrees: [
        {
          kind: 'group',
          logic: 'and',
          items: [
            { kind: 'rule', field: 'author', op: 'eq', value: { kind: 'me' } },
            { kind: 'rule', field: `cf.${CF_TASK}`, op: 'eq', value: TASK_1 },
          ],
        },
      ],
      resolvedActors: resolved,
      sort: [{ field: 'createdAt', dir: 'desc' }],
    };

    const count = await provider.count(user, query);
    expect(count).toBe(4);
    expect(countWhere).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('r.created_by = ANY('),
      }),
    );
  });
});
