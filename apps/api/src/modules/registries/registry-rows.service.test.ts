import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  REGISTRY_EVENTS,
  type AuthUser,
  type CustomFieldDefinition,
  type RegistryRow,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { NumberIssue } from '../custom-fields/ports/number-issue.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import type { RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowsQueryService } from './registry-rows-query.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from './registry-rows.repository.js';
import { RegistryRowsService } from './registry-rows.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000101';
const FIELD_COUNTER = '00000000-0000-4000-8000-000000000102';

const user: AuthUser = {
  id: USER_ID,
  email: 'user@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

function makeRegistry(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: FIELD_TEXT,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeRow(overrides: Partial<RegistryRowRecord> = {}): RegistryRowRecord {
  return {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_TEXT]: 'Запись 1', [FIELD_COUNTER]: '001' } as never,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeService(
  opts: {
    registry?: RegistryRecord;
    row?: RegistryRowRecord | null;
    viewer?: Partial<{
      canView: boolean;
      canCreate: boolean;
      canEdit: boolean;
      canDelete: boolean;
    }>;
    visible?: boolean;
    locked?: Set<string>;
  } = {},
) {
  const registry = opts.registry ?? makeRegistry();
  const row = opts.row === undefined ? makeRow() : opts.row;
  const viewer = {
    canView: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canManage: false,
    ...opts.viewer,
  };
  const defs: CustomFieldDefinition[] = [
    {
      id: FIELD_TEXT,
      number: 1,
      type: 'text',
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
    },
    {
      id: FIELD_COUNTER,
      number: 2,
      type: 'counter',
      name: 'Номер',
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
      sortOrder: 1,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    },
  ];

  const query = { requireRegistryAccess: vi.fn(async () => ({ registry, viewer })) };
  const rowsRepo = {
    findById: vi.fn(async () => row),
    create: vi.fn(async (data: Record<string, unknown>) =>
      makeRow(data as Partial<RegistryRowRecord>),
    ),
    updateCustomFields: vi.fn(async (_id: string, cf: unknown) =>
      makeRow({ ...(row ?? {}), customFields: cf as never }),
    ),
    deleteById: vi.fn(async () => undefined),
  };
  const access = { isRowContextVisible: vi.fn(async () => opts.visible ?? true) };
  const hydrator = {
    hydrateMany: vi.fn(async (_u: unknown, _reg: unknown, list: RegistryRowRecord[]) =>
      list.map(
        (r) =>
          ({
            id: r.id,
            customFields: r.customFields,
          }) as unknown as RegistryRow,
      ),
    ),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const cfRegistry = {
    definitions: vi.fn(async () => defs),
    prepareCreate: vi.fn(async ({ input }: { input: Record<string, unknown> }) => input),
    prepareUpdate: vi.fn(
      async ({
        current,
        patch,
      }: {
        current: Record<string, unknown>;
        patch: Record<string, unknown>;
      }) => ({
        next: { ...current, ...patch },
        changes: Object.keys(patch).map((fieldId) => ({ fieldId })),
      }),
    ),
  };
  const formulaCells = {
    lockedFieldIds: vi.fn(async () => opts.locked ?? new Set<string>()),
    cleanupHost: vi.fn(async () => undefined),
  };
  const numbering = {
    planOnCreate: vi.fn(async () => ({
      ok: true,
      issue: vi.fn(async () => ({ [FIELD_COUNTER]: '002' })),
    })),
  };
  const projects = {
    assertTaskProjectVisible: vi.fn(async () => undefined),
    assertNodeAllowed: vi.fn(async () => undefined),
    numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
  };
  const tasks = { visibleFor: vi.fn(async () => true) };

  const service = new RegistryRowsService(
    query as unknown as RegistryRowsQueryService,
    rowsRepo as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    hydrator as unknown as RegistryRowsHydrator,
    txRunner as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
    cfRegistry as unknown as CustomFieldRegistry,
    formulaCells as unknown as FormulaCells,
    numbering as unknown as NumberIssue,
    projects as unknown as ProjectReader,
    tasks as unknown as TaskRefReader,
  );
  return { service, rowsRepo, eventBus, numbering, cfRegistry };
}

describe('RegistryRowsService (#636)', () => {
  it('create: выдаёт номер счётчика и эмитит registry.row_created', async () => {
    const { service, eventBus, rowsRepo } = makeService();
    const result = await service.create(user, REG_ID, {
      customFields: { [FIELD_TEXT]: 'Новая запись', [FIELD_COUNTER]: 'ПОДДЕЛКА' },
      confirmEmptyNumberParts: false,
    });
    expect((result.customFields as Record<string, unknown>)[FIELD_COUNTER]).toBe('002');
    expect(rowsRepo.create).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_CREATED,
      expect.objectContaining({ registryId: REG_ID }),
      expect.objectContaining({ actorId: USER_ID }),
    );
  });

  it('update: запрещает правку без права edit (403), правку счётчика (422) и формулы (422)', async () => {
    const { service: noEdit } = makeService({ viewer: { canEdit: false } });
    await expect(
      noEdit.update(user, REG_ID, ROW_ID, { customFields: { [FIELD_TEXT]: 'Правка' } }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const { service } = makeService();
    await expect(
      service.update(user, REG_ID, ROW_ID, { customFields: { [FIELD_COUNTER]: '999' } }),
    ).rejects.toMatchObject({ code: ErrorCode.NUMBER_CELL_IMMUTABLE, httpStatus: 422 });

    const { service: lockedSvc } = makeService({ locked: new Set([FIELD_TEXT]) });
    await expect(
      lockedSvc.update(user, REG_ID, ROW_ID, { customFields: { [FIELD_TEXT]: 'X' } }),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_CELL_LOCKED, httpStatus: 422 });

    // Регрессия: формула привязки колонки (`bindingFormulas`) блокирует PATCH даже при пустом lockedFieldIds
    // (например, restricted-реестр или строка с taskId, где фоновый record() вернул бы null).
    const boundFormulaDef: CustomFieldDefinition = {
      id: FIELD_TEXT,
      number: 1,
      type: 'text',
      name: 'Вычисляемое',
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
      bindingFormulas: { [REG_ID]: { kind: 'literal', value: 'auto' } },
      sortOrder: 0,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    const { service: boundSvc, cfRegistry: boundCf } = makeService({
      row: makeRow({ taskId: '00000000-0000-4000-8000-000000000099' }),
    });
    boundCf.definitions.mockResolvedValue([boundFormulaDef]);
    await expect(
      boundSvc.update(user, REG_ID, ROW_ID, { customFields: { [FIELD_TEXT]: 'Подделка' } }),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_CELL_LOCKED, httpStatus: 422 });
  });

  it('deleteRow: удаляет строку с проверкой права delete и эмитит registry.row_deleted', async () => {
    const { service, rowsRepo, eventBus } = makeService();
    await service.deleteRow(user, REG_ID, ROW_ID);
    expect(rowsRepo.deleteById).toHaveBeenCalledWith(ROW_ID, expect.anything());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      REGISTRY_EVENTS.ROW_DELETED,
      expect.objectContaining({ registryId: REG_ID, rowId: ROW_ID }),
      expect.anything(),
    );

    const { service: noDel } = makeService({ viewer: { canDelete: false } });
    await expect(noDel.deleteRow(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });

  it('deleteRow: строка из скрытого секретного проекта возвращает 404 без оракула', async () => {
    const { service } = makeService({ visible: false });
    await expect(service.deleteRow(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });
  });
});
