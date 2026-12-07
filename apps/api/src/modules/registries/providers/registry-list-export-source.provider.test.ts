import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  type AuthUser,
  type CustomFieldDefinition,
  type RegistryRow,
} from '@nodus/contracts';

import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ListExportQuery } from '../../views/list-export-source.port.js';
import type { RegistriesRepository, RegistryRecord } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import type { RegistryRowsHydrator } from '../registry-rows-hydrator.js';
import type { RegistryRowRecord, RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryListExportSourceProvider } from './registry-list-export-source.provider.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_1 = '00000000-0000-4000-8000-000000000021';
const ROW_2 = '00000000-0000-4000-8000-000000000022';
const ROW_3 = '00000000-0000-4000-8000-000000000023';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000101';
const FIELD_BOOL = '00000000-0000-4000-8000-000000000102';
const FIELD_USER = '00000000-0000-4000-8000-000000000103';

const user: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Создаёт определение поля. */
function def(id: string, type: CustomFieldDefinition['type']): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type,
    name: id,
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

/** Создаёт запись реестра. */
function makeRegistry(): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_TEXT,
    code: null,
    appendOnly: false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Создаёт сырую запись строки реестра. */
function makeRawRow(id: string): RegistryRowRecord {
  return {
    id,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: {} as never,
    annulledAt: null,
    annulledBy: null,
    annulReason: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Создаёт гидрированную строку реестра для экспорта. */
function makeHydratedRow(id: string, title: string): RegistryRow {
  return {
    id,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    context: {
      project: { id: 'p1', name: 'Объект А' },
      node: { id: 'n1', name: 'Раздел 1' },
      task: { id: 't1', number: 15, title: 'Проверить чертёж' },
      letter: null,
    },
    customFields: { [FIELD_TEXT]: title, [FIELD_BOOL]: true, [FIELD_USER]: USER_ID },
    customFieldRefs: [
      { kind: 'user', id: USER_ID, name: 'Иван Петров', avatarUrl: null, archived: false },
    ],
    displayTitle: title,
    createdBy: { id: USER_ID, displayName: 'Иван Петров', avatarUrl: null },
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

/** Собирает RegistryListExportSourceProvider с моками. */
function makeProvider(
  opts: { registry?: RegistryRecord | null; canView?: boolean; totalCount?: number } = {},
) {
  const registries = {
    findById: vi.fn(async () => (opts.registry === undefined ? makeRegistry() : opts.registry)),
  };
  const rowsRepo = {
    countWhere: vi.fn(async () => opts.totalCount ?? 3),
    page: vi.fn(),
    findManyByIds: vi.fn(async (ids: string[]) => ids.map((id) => makeRawRow(id))),
  };
  const access = {
    resolveActor: vi.fn(async () => ({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManage: false,
    })),
    viewerAccessFor: vi.fn(() => ({
      canView: opts.canView ?? true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canManage: false,
    })),
    resolveVisibilityFilter: vi.fn(async () => ({ hiddenProjectIds: [], hiddenTaskIds: [] })),
  };
  const hydrator = {
    hydrateMany: vi.fn(async (_u: unknown, _r: unknown, list: RegistryRowRecord[]) =>
      list.map((r) => makeHydratedRow(r.id, `Строка ${r.id.slice(-2)}`)),
    ),
  };
  const cfRegistry = {
    definitions: vi.fn(async () => [
      def(FIELD_TEXT, 'text'),
      def(FIELD_BOOL, 'bool'),
      def(FIELD_USER, 'user'),
    ]),
  };

  const provider = new RegistryListExportSourceProvider(
    registries as unknown as RegistriesRepository,
    rowsRepo as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    hydrator as unknown as RegistryRowsHydrator,
    cfRegistry as unknown as CustomFieldRegistry,
  );
  return { provider, rowsRepo };
}

const baseQuery: ListExportQuery = {
  entity: 'registry_row',
  scope: { kind: 'registry', registryId: REG_ID },
  filter: [{ kind: 'field', field: `cf.${FIELD_TEXT}`, op: 'contains', value: 'Стр' }],
  sort: [{ field: 'createdAt', dir: 'asc' }],
};

describe('RegistryListExportSourceProvider (#636)', () => {
  it('supports: поддерживает только сущность registry_row', () => {
    const { provider } = makeProvider();
    expect(provider.supports('registry_row')).toBe(true);
    expect(provider.supports('task')).toBe(false);
  });

  it('count: валидирует scope, права на реестр и возвращает количество видимых строк', async () => {
    const { provider } = makeProvider({ totalCount: 14 });
    expect(await provider.count(user, baseQuery)).toBe(14);

    await expect(
      provider.count(user, { ...baseQuery, scope: { kind: 'all' } as never }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, httpStatus: 400 });

    const { provider: noReg } = makeProvider({ registry: null });
    await expect(noReg.count(user, baseQuery)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { provider: noView } = makeProvider({ canView: false });
    await expect(noView.count(user, baseQuery)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });
  });

  it('rows: выгружает батчами по курсору, форматирует системные колонки и кастомные поля', async () => {
    const { provider, rowsRepo } = makeProvider();
    rowsRepo.page
      .mockResolvedValueOnce({
        ids: [ROW_1, ROW_2, ROW_3],
        sortValues: [[NOW.toISOString()], [NOW.toISOString()], [NOW.toISOString()]],
      })
      .mockResolvedValueOnce({
        ids: [ROW_3],
        sortValues: [[NOW.toISOString()]],
      });

    const collected = [];
    for await (const item of provider.rows(user, baseQuery, 2)) {
      collected.push(item);
    }

    expect(collected.map((r) => r.id)).toEqual([ROW_1, ROW_2, ROW_3]);
    expect(collected[0]?.values).toMatchObject({
      createdAt: NOW.toISOString(),
      author: 'Иван Петров',
      project: 'Объект А',
      folder: 'Раздел 1',
      task: '#15 Проверить чертёж',
      [`cf.${FIELD_TEXT}`]: 'Строка 21',
      [`cf.${FIELD_BOOL}`]: 'да',
      [`cf.${FIELD_USER}`]: 'Иван Петров',
    });
    expect(rowsRepo.page).toHaveBeenCalledTimes(2);
  });

  it('rows: завершает генератор сразу при пустом результате первой страницы', async () => {
    const { provider, rowsRepo } = makeProvider();
    rowsRepo.page.mockResolvedValueOnce({ ids: [], sortValues: [] });

    const collected = [];
    for await (const item of provider.rows(user, baseQuery, 500)) {
      collected.push(item);
    }
    expect(collected).toEqual([]);
    expect(rowsRepo.findManyByIds).not.toHaveBeenCalled();
  });
});
