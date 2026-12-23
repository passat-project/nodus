import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { NumberActor } from '../../custom-fields/ports/number-host.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { RegistriesRepository, RegistryRecord } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryNumberHostProvider } from './registry-number-host.provider.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const PROJ_HIDDEN = '00000000-0000-4000-8000-000000000031';
const NODE_CHILD = '00000000-0000-4000-8000-000000000032';
const NODE_ROOT = '00000000-0000-4000-8000-000000000033';
const TASK_ID = '00000000-0000-4000-8000-000000000040';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const actor: NumberActor = { id: USER_ID, permissions: [] };

/** Создаёт запись строки реестра. */
function makeRow(overrides: Partial<RegistryRowRecord> = {}): RegistryRowRecord {
  return {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: PROJ_ID,
    nodeId: NODE_CHILD,
    taskId: TASK_ID,
    letterId: null,
    customFields: { [FIELD_ID]: 'АБВ' } as never,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Создаёт запись реестра. */
function makeRegistry(): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал регистрации',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: null,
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

/** Собирает RegistryNumberHostProvider с моками и транзакцией. */
function makeDeps(
  opts: {
    foundRows?: RegistryRowRecord[];
    rowById?: RegistryRowRecord | null;
    registry?: RegistryRecord | null;
    hiddenProjectIds?: string[];
    hiddenTaskIds?: string[];
    rowVisible?: boolean;
    canView?: boolean;
    flagEnabled?: boolean;
  } = {},
) {
  const foundRows = opts.foundRows ?? [makeRow()];
  const tx = {
    registryRow: { findMany: vi.fn(async () => foundRows) },
    $queryRaw: vi.fn(async () => [{ count: 7 }]),
  } as unknown as TransactionClient;

  const reg = opts.registry === undefined ? makeRegistry() : opts.registry;
  const registries = {
    findById: vi.fn(async () => reg),
    findAll: vi.fn(async () => (reg ? [reg] : [])),
  };
  const rows = {
    lockManyForUpdate: vi.fn(async () => undefined),
    findByRowId: vi.fn(async () =>
      opts.rowById === undefined ? (foundRows[0] ?? null) : opts.rowById,
    ),
    updateCustomFields: vi.fn(async (id: string, cf: unknown) => ({ id, customFields: cf })),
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
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canManage: false,
    })),
    resolveVisibilityFilter: vi.fn(async () => ({
      hiddenProjectIds: opts.hiddenProjectIds ?? [],
      hiddenTaskIds: opts.hiddenTaskIds ?? [],
      hiddenLetterIds: [],
      hiddenNodeIds: [],
    })),
    isRowContextVisible: vi.fn(async () => opts.rowVisible ?? true),
  };
  const projects = {
    numberContext: vi.fn(async () => ({
      projects: [{ id: PROJ_ID, portfolioId: 'pf-1', typeId: 'pt-1', values: { pKey: 'P1' } }],
      nodes: [
        { id: NODE_CHILD, kindId: 'nk-child', parentId: NODE_ROOT, values: { nKey: 'N2' } },
        { id: NODE_ROOT, kindId: 'nk-root', parentId: null, values: { nKey: 'N1' } },
      ],
    })),
  };
  const flags = { isEnabled: vi.fn(async () => opts.flagEnabled ?? true) };

  const provider = new RegistryNumberHostProvider(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    projects as unknown as ProjectReader,
    flags as never,
  );
  return { provider, tx, rows, registries, projects };
}

describe('RegistryNumberHostProvider (#636)', () => {
  it('listHosts: возвращает [] при пустом typeIds или пустой БД', async () => {
    const { provider, tx, projects } = makeDeps({ foundRows: [] });
    expect(await provider.listHosts(tx, actor, [])).toEqual([]);
    expect(await provider.listHosts(tx, actor, [REG_ID])).toEqual([]);
    expect(projects.numberContext).not.toHaveBeenCalled();
  });

  it('listHosts: собирает иерархию папок, источники проекта и выставляет visible=false для скрытых контекстов', async () => {
    const visibleRow = makeRow({ id: ROW_ID, projectId: PROJ_ID, nodeId: NODE_CHILD });
    const hiddenRow = makeRow({
      id: '00000000-0000-4000-8000-000000000021',
      projectId: PROJ_HIDDEN,
      nodeId: null,
      taskId: null,
    });
    const { provider, tx } = makeDeps({
      foundRows: [visibleRow, hiddenRow],
      hiddenProjectIds: [PROJ_HIDDEN],
    });

    const records = await provider.listHosts(tx, actor, [REG_ID]);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      kind: 'registry_row',
      id: ROW_ID,
      typeId: REG_ID,
      visible: true,
      order: NOW.getTime(),
      target: {
        host: 'registry_row',
        typeId: REG_ID,
        projectId: PROJ_ID,
        portfolioId: 'pf-1',
        projectTypeId: 'pt-1',
        parentTaskId: TASK_ID,
        folders: [
          { id: NODE_CHILD, kindId: 'nk-child' },
          { id: NODE_ROOT, kindId: 'nk-root' },
        ],
        sources: {
          self: { [FIELD_ID]: 'АБВ' },
          project: { pKey: 'P1' },
          folders: [
            { kindId: 'nk-child', values: { nKey: 'N2' } },
            { kindId: 'nk-root', values: { nKey: 'N1' } },
          ],
        },
      },
    });
    expect(records[1]?.visible).toBe(false);
  });

  it('findHost: проверяет kind, существование, видимость и находит запись по id', async () => {
    const { provider, tx } = makeDeps();
    expect(await provider.findHost(tx, actor, 'task', ROW_ID)).toBeNull();
    expect((await provider.findHost(tx, actor, 'registry_row', ROW_ID))?.id).toBe(ROW_ID);

    const { provider: missing, tx: tx2 } = makeDeps({ rowById: null });
    expect(await missing.findHost(tx2, actor, 'registry_row', ROW_ID)).toBeNull();

    const { provider: hidden, tx: tx3 } = makeDeps({ rowVisible: false });
    expect(await hidden.findHost(tx3, actor, 'registry_row', ROW_ID)).toBeNull();
  });

  it('writeNumber, resolveRef и countWithoutNumber работают корректно', async () => {
    const { provider, tx, rows } = makeDeps();
    await provider.writeNumber(tx, 'task', ROW_ID, FIELD_ID, '001');
    expect(rows.updateCustomFields).not.toHaveBeenCalled();

    await provider.writeNumber(tx, 'registry_row', ROW_ID, FIELD_ID, '007');
    expect(rows.updateCustomFields).toHaveBeenCalledWith(ROW_ID, { [FIELD_ID]: '007' }, tx);

    expect(
      await provider.resolveRef(tx, { entity: 'folder', id: REG_ID } as never, actor),
    ).toBeNull();
    expect(await provider.resolveRef(tx, { entity: 'type', id: REG_ID }, actor)).toEqual({
      entity: 'type',
      id: REG_ID,
      name: 'Журнал регистрации',
      path: [],
      hidden: false,
      deleted: false,
    });

    // Скрытый реестр не раскрывает название постороннему пользователю (SEC-5).
    const { provider: hiddenReg, tx: txHidden } = makeDeps({ canView: false });
    expect(await hiddenReg.resolveRef(txHidden, { entity: 'type', id: REG_ID }, actor)).toEqual({
      entity: 'type',
      id: REG_ID,
      name: 'Скрытый реестр',
      path: [],
      hidden: true,
      deleted: false,
    });

    const { provider: missingReg, tx: tx2 } = makeDeps({ registry: null });
    expect(await missingReg.resolveRef(tx2, { entity: 'type', id: REG_ID }, actor)).toBeNull();

    expect(await provider.countWithoutNumber(tx, [], FIELD_ID)).toBe(0);
    expect(await provider.countWithoutNumber(tx, [REG_ID], FIELD_ID)).toBe(7);

    expect(await provider.lockAndCheckNumberEmpty(tx, 'task', ROW_ID, FIELD_ID)).toBe(false);
    expect(await provider.lockAndCheckNumberEmpty(tx, 'registry_row', ROW_ID, FIELD_ID)).toBe(
      false,
    );
    rows.findByRowId.mockResolvedValueOnce(makeRow({ customFields: {} as never }));
    expect(await provider.lockAndCheckNumberEmpty(tx, 'registry_row', ROW_ID, FIELD_ID)).toBe(true);
  });
});
