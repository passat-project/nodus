import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, type CustomFieldDefinition } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistriesRepository, RegistryRecord } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryReaderProvider } from './registry-reader.provider.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const REG_ARCH_ID = '00000000-0000-4000-8000-000000000011';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const ROW_HIDDEN_ID = '00000000-0000-4000-8000-000000000021';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const PROJ_HIDDEN = '00000000-0000-4000-8000-000000000030';
const TASK_HIDDEN = '00000000-0000-4000-8000-000000000040';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const actor: ProjectActor = { id: USER_ID, permissions: [] };

/** Создаёт тестовую запись реестра. */
function makeRegistry(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [{ fieldId: FIELD_ID, state: 'optional' }] } as never,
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

/** Создаёт тестовую строку реестра. */
function makeRow(overrides: Partial<RegistryRowRecord> = {}): RegistryRowRecord {
  return {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: null,
    nodeId: null,
    taskId: null,
    letterId: null,
    customFields: { [FIELD_ID]: 'Запись 1' } as never,
    annulledAt: null,
    annulledBy: null,
    annulReason: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Собирает RegistryReaderProvider с моками репозиториев и доступа. */
function makeProvider(
  opts: {
    registriesList?: RegistryRecord[];
    registryById?: RegistryRecord | null;
    rowsList?: RegistryRowRecord[];
    rowById?: RegistryRowRecord | null;
    canView?: boolean;
    canManage?: boolean;
    rowVisible?: boolean;
    hiddenProjectIds?: string[];
    hiddenTaskIds?: string[];
  } = {},
) {
  const reg = opts.registryById === undefined ? makeRegistry() : opts.registryById;
  const registriesList = opts.registriesList ?? (reg ? [reg] : []);
  const rowsList = opts.rowsList ?? [makeRow()];
  const registries = {
    findAll: vi.fn(async () => registriesList),
    findById: vi.fn(async () => reg),
    removeFieldFromForms: vi.fn(async () => undefined),
  };
  const rows = {
    countWithField: vi.fn(async () => 4),
    findById: vi.fn(async () =>
      opts.rowById === undefined ? (rowsList[0] ?? null) : opts.rowById,
    ),
    findManyByIds: vi.fn(async (ids: string[]) => rowsList.filter((r) => ids.includes(r.id))),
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
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canManage: opts.canManage ?? false,
    })),
    isRowContextVisible: vi.fn(async (row: RegistryRowRecord) => {
      if (opts.rowVisible !== undefined) return opts.rowVisible;
      if (row.projectId && (opts.hiddenProjectIds ?? []).includes(row.projectId)) return false;
      if (row.taskId && (opts.hiddenTaskIds ?? []).includes(row.taskId)) return false;
      return true;
    }),
    resolveVisibilityFilter: vi.fn(async () => ({
      hiddenProjectIds: opts.hiddenProjectIds ?? [],
      hiddenTaskIds: opts.hiddenTaskIds ?? [],
    })),
  };
  const cfRegistry = {
    definitions: vi.fn(async () => [
      {
        id: FIELD_ID,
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
      } satisfies CustomFieldDefinition,
    ]),
  };

  const provider = new RegistryReaderProvider(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    cfRegistry as unknown as CustomFieldRegistry,
  );
  return { provider, registries, rows, access };
}

describe('RegistryReaderProvider (#636)', () => {
  it('listRefs, existsActive, countRowsWithField, listFormsUsingField и removeFieldFromForms работают корректно', async () => {
    const arch = makeRegistry({
      id: REG_ARCH_ID,
      name: 'Архивный',
      archivedAt: NOW,
      formJson: { fields: [] } as never,
    });
    const { provider, registries } = makeProvider({ registriesList: [makeRegistry(), arch] });

    const refs = await provider.listRefs([REG_ID, REG_ARCH_ID]);
    expect(refs).toHaveLength(2);
    expect(refs[1]?.archivedAt).toBe(NOW.toISOString());

    expect(await provider.existsActive(REG_ID)).toBe(true);
    const { provider: archProv } = makeProvider({ registryById: arch });
    expect(await archProv.existsActive(REG_ARCH_ID)).toBe(false);
    const { provider: missingProv } = makeProvider({ registryById: null });
    expect(await missingProv.existsActive(REG_ID)).toBe(false);

    expect(await provider.countRowsWithField(FIELD_ID)).toBe(4);
    expect(await provider.listFormsUsingField(FIELD_ID)).toEqual([
      { registryId: REG_ID, name: 'Журнал' },
    ]);

    await provider.removeFieldFromForms(FIELD_ID, [REG_ID], {} as TransactionClient);
    expect(registries.removeFieldFromForms).toHaveBeenCalledWith(
      FIELD_ID,
      [REG_ID],
      expect.anything(),
    );
  });

  it('rowVisibleFor: проверяет существование реестра, архивность, право view, строку и свежую видимость контекста', async () => {
    const { provider: ok, access } = makeProvider();
    expect(await ok.rowVisibleFor(ROW_ID, REG_ID, actor)).toBe(true);
    expect(access.isRowContextVisible).toHaveBeenCalledWith(expect.anything(), actor, {
      fresh: true,
    });

    const { provider: archived } = makeProvider({
      registryById: makeRegistry({ archivedAt: NOW }),
    });
    expect(await archived.rowVisibleFor(ROW_ID, REG_ID, actor)).toBe(false);

    const { provider: noView } = makeProvider({ canView: false });
    expect(await noView.rowVisibleFor(ROW_ID, REG_ID, actor)).toBe(false);

    const { provider: noRow } = makeProvider({ rowById: null });
    expect(await noRow.rowVisibleFor(ROW_ID, REG_ID, actor)).toBe(false);
  });

  it('rowRefsFor: фильтрует по правам и скрытым контекстам с актором и работает fail-closed без актора', async () => {
    const visibleRow = makeRow({ id: ROW_ID, customFields: { [FIELD_ID]: 'Видимая' } as never });
    const hiddenByProj = makeRow({ id: ROW_HIDDEN_ID, projectId: PROJ_HIDDEN });
    const hiddenByTask = makeRow({
      id: '00000000-0000-4000-8000-000000000022',
      taskId: TASK_HIDDEN,
    });
    const { provider } = makeProvider({
      rowsList: [visibleRow, hiddenByProj, hiddenByTask],
      hiddenProjectIds: [PROJ_HIDDEN],
      hiddenTaskIds: [TASK_HIDDEN],
    });

    expect(await provider.rowRefsFor(actor, [])).toEqual([]);
    const forActor = await provider.rowRefsFor(actor, [ROW_ID, ROW_HIDDEN_ID, hiddenByTask.id]);
    expect(forActor).toEqual([{ id: ROW_ID, registryId: REG_ID, name: 'Видимая' }]);

    // Fail-closed: без актора ссылки не раскрываются.
    const withoutActor = await provider.rowRefsFor(undefined, [ROW_ID, ROW_HIDDEN_ID]);
    expect(withoutActor).toEqual([]);

    // rowExistsInRegistry: проверяет существование строки в активном реестре без actor-фильтра.
    expect(await provider.rowExistsInRegistry(ROW_ID, REG_ID)).toBe(true);
    const { provider: archived } = makeProvider({
      registryById: makeRegistry({ archivedAt: NOW }),
    });
    expect(await archived.rowExistsInRegistry(ROW_ID, REG_ID)).toBe(false);
  });

  it('hasAccessibleRegistry и canViewRegistry: учитывают права просмотра, архив и canManage', async () => {
    const { provider: mgr } = makeProvider({ canManage: true, registriesList: [] });
    expect(await mgr.hasAccessibleRegistry(actor)).toBe(true);

    const { provider: userDenied } = makeProvider({ canView: false });
    expect(await userDenied.hasAccessibleRegistry(actor)).toBe(false);
    expect(await userDenied.canViewRegistry(REG_ID, actor)).toBe(false);

    const { provider: archUser } = makeProvider({
      registryById: makeRegistry({ archivedAt: NOW }),
      canManage: false,
    });
    expect(await archUser.canViewRegistry(REG_ID, actor)).toBe(false);

    const { provider: archAdmin } = makeProvider({
      registryById: makeRegistry({ archivedAt: NOW }),
      canManage: true,
    });
    expect(await archAdmin.canViewRegistry(REG_ID, actor)).toBe(true);
  });
});
