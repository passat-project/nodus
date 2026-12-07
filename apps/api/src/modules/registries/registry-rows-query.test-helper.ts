import { vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  type AuthUser,
  type CustomFieldDefinition,
  type RegistryRow,
} from '@nodus/contracts';

import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistriesRepository, RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';

export const NOW = new Date('2026-12-03T10:00:00.000Z');
export const REG_ID = '00000000-0000-4000-8000-000000000010';
export const ROW_ID = '00000000-0000-4000-8000-000000000020';
export const ROW_ID_2 = '00000000-0000-4000-8000-000000000021';
export const USER_ID = '00000000-0000-4000-8000-000000000001';
export const FIELD_ID = '00000000-0000-4000-8000-000000000101';
export const FIELD_NUM = '00000000-0000-4000-8000-000000000102';
export const PROJ_ID = '00000000-0000-4000-8000-000000000030';
export const TASK_ID = '00000000-0000-4000-8000-000000000040';

export const testUser: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Создаёт тестовую запись реестра. */
export function makeRegistry(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_ID,
    code: null,
    appendOnly: false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Создаёт сырую запись строки реестра. */
export function makeRow(id = ROW_ID, title = 'Запись'): RegistryRowRecord {
  return {
    id,
    registryId: REG_ID,
    projectId: PROJ_ID,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_ID]: title } as never,
    annulledAt: null,
    annulledBy: null,
    annulReason: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Создаёт определение поля реестра. */
export function makeDef(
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
export function makeRegistryQueryDeps(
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
