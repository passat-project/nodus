import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  type AuthUser,
  type CustomFieldDefinition,
  type ListRegistryRowsQuery,
  type RegistryRow,
} from '@nodus/contracts';

import { encodeCursor } from '../../core/pagination/cursor.util.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistriesRepository, RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const ROW_ID_2 = '00000000-0000-4000-8000-000000000021';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const FIELD_NUM = '00000000-0000-4000-8000-000000000102';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const TASK_ID = '00000000-0000-4000-8000-000000000040';

const user: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Создаёт тестовую запись реестра. */
function makeRegistry(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_ID,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Создаёт сырую запись строки реестра. */
function makeRow(id = ROW_ID, title = 'Запись'): RegistryRowRecord {
  return {
    id,
    registryId: REG_ID,
    projectId: PROJ_ID,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_ID]: title } as never,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Создаёт определение поля реестра. */
function makeDef(
  id = FIELD_ID,
  type: CustomFieldDefinition['type'] = 'text',
): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type,
    name: 'Название',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [REG_ID],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

/** Собирает сервис запросов строк реестра с управляемыми моками зависимостей. */
function makeDeps(
  opts: {
    registry?: RegistryRecord | null;
    canView?: boolean;
    canCreate?: boolean;
    canManage?: boolean;
    pageIds?: string[];
    sortValues?: (string | number | null)[][];
    rawRows?: RegistryRowRecord[];
    rowById?: RegistryRowRecord | null;
    contextVisible?: boolean;
    projRefs?: { id: string; name: string }[];
    taskVisible?: boolean;
    hiddenProjectIds?: string[];
  } = {},
) {
  const registry = opts.registry === undefined ? makeRegistry() : opts.registry;
  const rawRows = opts.rawRows ?? [makeRow(ROW_ID, 'Первая')];
  const registries = { findById: vi.fn(async () => registry) };
  const rows = {
    page: vi.fn(async () => ({
      ids: opts.pageIds ?? rawRows.map((r) => r.id),
      sortValues: opts.sortValues ?? rawRows.map((r) => [r.createdAt.toISOString()]),
    })),
    groups: vi.fn(async () => [{ key: 'А', count: 2, totals: [10n, 20] }]),
    totals: vi.fn(async () => ({ count: 2, t0: 2, t1: 15n })),
    findManyByIds: vi.fn(async (ids: string[]) => rawRows.filter((r) => ids.includes(r.id))),
    findById: vi.fn(async () => (opts.rowById === undefined ? (rawRows[0] ?? null) : opts.rowById)),
  };
  const access = {
    resolveActor: vi.fn(async () => ({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManage: opts.canManage ?? false,
    })),
    viewerAccessFor: vi.fn(() => ({
      canView: opts.canView ?? true,
      canCreate: opts.canCreate ?? true,
      canEdit: true,
      canDelete: true,
      canManage: opts.canManage ?? false,
    })),
    resolveVisibilityFilter: vi.fn(async () => ({
      hiddenProjectIds: opts.hiddenProjectIds ?? [],
      hiddenTaskIds: [],
    })),
    isRowContextVisible: vi.fn(async () => opts.contextVisible ?? true),
  };
  const hydrator = {
    hydrateMany: vi.fn(async (_u: unknown, _r: unknown, list: RegistryRowRecord[]) =>
      list.map((r) => ({ id: r.id, customFields: r.customFields }) as unknown as RegistryRow),
    ),
  };
  const cfRegistry = {
    definitions: vi.fn(async () => [makeDef(FIELD_ID, 'text'), makeDef(FIELD_NUM, 'number')]),
  };
  const projects = { refsFor: vi.fn(async () => opts.projRefs ?? [{ id: PROJ_ID, name: 'П1' }]) };
  const tasks = { visibleFor: vi.fn(async () => opts.taskVisible ?? true) };
  const nodes = { visibleFor: vi.fn(async () => true) };
  const letters = { visibleFor: vi.fn(async () => true) };

  const service = new RegistryRowsQueryService(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    hydrator as unknown as RegistryRowsHydrator,
    cfRegistry as unknown as CustomFieldRegistry,
    projects as unknown as ProjectReader,
    tasks as unknown as TaskRefReader,
    nodes as never,
    letters as never,
  );
  return { service, rows, access, projects, tasks, nodes, letters };
}

describe('RegistryRowsQueryService (#636)', () => {
  it('list: отклоняет доступ без права view, к отсутствующему и архивному реестру как 404', async () => {
    const { service: noReg } = makeDeps({ registry: null });
    await expect(
      noReg.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { service: noView } = makeDeps({ canView: false });
    await expect(
      noView.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { service: archUser } = makeDeps({
      registry: makeRegistry({ archivedAt: NOW }),
      canManage: false,
    });
    await expect(
      archUser.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
    });

    const { service: archAdmin } = makeDeps({
      registry: makeRegistry({ archivedAt: NOW }),
      canManage: true,
      pageIds: [],
      rawRows: [],
    });
    const res = await archAdmin.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery);
    expect(res.items).toEqual([]);
  });

  it('list: проверяет видимость scopeKind project/task и отклоняет скрытую рамку 404', async () => {
    const { service: badProj } = makeDeps({ projRefs: [] });
    await expect(
      badProj.list(user, REG_ID, {
        limit: 20,
        scopeKind: 'project',
        scopeId: PROJ_ID,
      } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN, httpStatus: 404 });

    const { service: badTask } = makeDeps({ taskVisible: false });
    await expect(
      badTask.list(user, REG_ID, {
        limit: 20,
        scopeKind: 'task',
        scopeId: TASK_ID,
      } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN, httpStatus: 404 });

    const { service: okFolder, rows } = makeDeps();
    await okFolder.list(user, REG_ID, {
      limit: 20,
      scopeKind: 'node',
      scopeId: PROJ_ID,
    } as ListRegistryRowsQuery);
    expect(rows.page).toHaveBeenCalledTimes(1);
  });

  it('list: поддерживает search, ext-фильтры, сортировку, группы, итоги и скрытые проекты', async () => {
    const { service, rows, access } = makeDeps({
      hiddenProjectIds: ['00000000-0000-4000-8000-000000000099'],
      pageIds: [ROW_ID, ROW_ID_2],
      sortValues: [
        ['А', 1],
        ['Б', 2],
      ],
      rawRows: [makeRow(ROW_ID, 'Первая'), makeRow(ROW_ID_2, 'Вторая')],
    });
    const res = await service.list(user, REG_ID, {
      limit: 1,
      search: 'Перв',
      filter: [{ kind: 'field', field: `cf.${FIELD_ID}`, op: 'contains', value: 'Перв' }],
      sort: [{ field: 'createdAt', dir: 'asc' }],
      group: { field: `cf.${FIELD_ID}` },
      totals: [{ fn: 'count' }, { field: `cf.${FIELD_NUM}`, fn: 'sum' }],
    });

    expect(access.resolveVisibilityFilter).toHaveBeenCalledWith(user, { registryId: REG_ID });
    expect(res.items).toHaveLength(1);
    expect(res.nextCursor).toBeTruthy();
    expect(res.groups).toEqual([
      {
        key: 'А',
        count: 2,
        totals: [
          { fn: 'count', value: 10 },
          { fn: 'sum', value: 20 },
        ],
      },
    ]);
    expect(res.totals).toEqual([
      { fn: 'count', value: 2 },
      { fn: 'sum', value: 15 },
    ]);
    expect(rows.groups).toHaveBeenCalledTimes(1);
    expect(rows.totals).toHaveBeenCalledTimes(1);
  });

  it('list: при переданном cursor не пересчитывает groups/totals и возвращает пустой список при отсутствии строк', async () => {
    const { service, rows } = makeDeps({ pageIds: [], sortValues: [], rawRows: [] });
    const cursor = encodeCursor({ o: [NOW.toISOString()], id: ROW_ID });
    const res = await service.list(user, REG_ID, {
      limit: 20,
      cursor,
      group: { field: 'createdAt' },
      totals: [{ fn: 'count' }],
    });

    expect(res.items).toEqual([]);
    expect(res.nextCursor).toBeNull();
    expect(rows.groups).not.toHaveBeenCalled();
    expect(rows.totals).not.toHaveBeenCalled();
  });

  it('getById, lookup и requireRegistryAccess(create): проверяют видимость контекста и право создания', async () => {
    const { service } = makeDeps({ rawRows: [makeRow(ROW_ID, 'Видимая')] });
    const one = await service.getById(user, REG_ID, ROW_ID);
    expect(one.id).toBe(ROW_ID);

    const { service: hidden } = makeDeps({ contextVisible: false });
    await expect(hidden.getById(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const lookupRes = await service.lookup(user, REG_ID, { search: 'Вид', limit: 10 });
    expect(lookupRes.items).toEqual([
      { id: ROW_ID, registryId: REG_ID, label: 'Видимая', subtitle: null },
    ]);

    const { service: noCreate } = makeDeps({ canCreate: false });
    await expect(noCreate.requireRegistryAccess(user, REG_ID, 'create')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });

  it('list: принимает строковый numeric-курсор (Decimal из PostgreSQL) при сортировке по числу и отклоняет мусор', async () => {
    const { service, rows } = makeDeps({ pageIds: [], sortValues: [], rawRows: [] });
    const validNumericCursor = encodeCursor({ o: ['1234.50'], id: ROW_ID });
    const res = await service.list(user, REG_ID, {
      limit: 20,
      cursor: validNumericCursor,
      sort: [{ field: `cf.${FIELD_NUM}`, dir: 'desc' }],
    });
    expect(res.items).toEqual([]);
    expect(rows.page).toHaveBeenCalledTimes(1);

    const invalidNumericCursor = encodeCursor({ o: ['not-a-number'], id: ROW_ID });
    await expect(
      service.list(user, REG_ID, {
        limit: 20,
        cursor: invalidNumericCursor,
        sort: [{ field: `cf.${FIELD_NUM}`, dir: 'desc' }],
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      httpStatus: 400,
    });
  });
});
