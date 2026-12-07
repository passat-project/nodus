import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, type AuthUser } from '@nodus/contracts';

import type { RegistriesRepository, RegistryRecord } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import type { RegistryRowRecord, RegistryRowsRepository } from '../registry-rows.repository.js';
import { RegistryFormulaValuesProvider } from './registry-formula-values.provider.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_A = '00000000-0000-4000-8000-000000000030';
const PROJ_HIDDEN = '00000000-0000-4000-8000-000000000031';
const NODE_ID = '00000000-0000-4000-8000-000000000032';
const TASK_ID = '00000000-0000-4000-8000-000000000040';
const TASK_HIDDEN = '00000000-0000-4000-8000-000000000041';
const LETTER_ID = '00000000-0000-4000-8000-000000000050';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const actor: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Создаёт запись реестра с открытым просмотром (для тестов фонового режима). */
function makeRegistry(openView = true): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: {
      ...DEFAULT_REGISTRY_ACCESS,
      ...(openView ? { view: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] } } : {}),
    } as never,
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

/** Создаёт запись строки реестра. */
function makeRow(overrides: Partial<RegistryRowRecord> = {}): RegistryRowRecord {
  return {
    id: ROW_ID,
    registryId: REG_ID,
    projectId: PROJ_A,
    nodeId: NODE_ID,
    taskId: TASK_ID,
    letterId: null,
    customFields: { [FIELD_ID]: 123 } as never,
    createdBy: USER_ID,
    annulledAt: null,
    annulledBy: null,
    annulReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Собирает RegistryFormulaValuesProvider с управляемыми моками. */
function makeProvider(
  opts: {
    registry?: RegistryRecord | null;
    rowById?: RegistryRowRecord | null;
    rowsList?: RegistryRowRecord[];
    canView?: boolean;
    rowVisible?: boolean;
    hiddenProjectIds?: string[];
    hiddenTaskIds?: string[];
    secretProjectIds?: string[];
    flagEnabled?: boolean;
  } = {},
) {
  const rowsList = opts.rowsList ?? [makeRow()];
  const registries = {
    findById: vi.fn(async () => (opts.registry === undefined ? makeRegistry() : opts.registry)),
  };
  const rows = {
    findByRowId: vi.fn(async () =>
      opts.rowById === undefined ? (rowsList[0] ?? null) : opts.rowById,
    ),
    findActiveInScope: vi.fn(async () => rowsList),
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
    isRowContextVisible: vi.fn(async () => opts.rowVisible ?? true),
    resolveVisibilityFilter: vi.fn(async () => ({
      hiddenProjectIds: opts.hiddenProjectIds ?? [],
      hiddenTaskIds: opts.hiddenTaskIds ?? [],
    })),
  };
  const projects = {
    viewScopeFor: vi.fn(async () => ({
      visibleProjectIds: [],
      hiddenProjectIds: opts.secretProjectIds ?? [],
    })),
    freshViewScopeFor: vi.fn(async () => ({
      visibleProjectIds: [],
      hiddenProjectIds: opts.secretProjectIds ?? [],
    })),
  };
  const flags = {
    isEnabled: vi.fn(async () => opts.flagEnabled ?? true),
  };

  const provider = new RegistryFormulaValuesProvider(
    registries as unknown as RegistriesRepository,
    rows as unknown as RegistryRowsRepository,
    access as unknown as RegistryAccessService,
    projects as never,
    flags as never,
  );
  return { provider, rows };
}

describe('RegistryFormulaValuesProvider (#636)', () => {
  it('record: проверяет права/видимость с актором, fail-closed в фоновом режиме (секретные проекты/папки) и фичефлаг', async () => {
    const { provider } = makeProvider();
    // По умолчанию row имеет taskId — в фоновом режиме без refHost fail-closed (null).
    expect(await provider.record(ROW_ID)).toBeNull();
    // С refHost своей задачи (материализация формулы «Номер в книге» на «Изменении», #557) — разрешено,
    // но для чужой задачи по-прежнему null (SEC-1).
    expect(
      await provider.record(ROW_ID, {
        refHost: { kind: 'task', id: TASK_ID, projectId: PROJ_A, nodeId: NODE_ID },
      }),
    ).toMatchObject({ kind: 'registry_row', id: ROW_ID });
    expect(
      await provider.record(ROW_ID, {
        refHost: {
          kind: 'task',
          id: '00000000-0000-4000-8000-000000000999',
          projectId: PROJ_A,
          nodeId: NODE_ID,
        },
      }),
    ).toBeNull();
    // Без taskId/letterId/nodeId в открытом проекте и открытом реестре фоновый режим разрешён.
    const { provider: openRow } = makeProvider({
      rowById: makeRow({ taskId: null, letterId: null, nodeId: null }),
    });
    expect(await openRow.record(ROW_ID)).toMatchObject({
      kind: 'registry_row',
      id: ROW_ID,
      placeId: REG_ID,
      values: { [FIELD_ID]: 123 },
    });
    // В секретном проекте фоновый режим без актора блокируется (SEC-1).
    const { provider: secretBg } = makeProvider({
      rowById: makeRow({ projectId: PROJ_HIDDEN, taskId: null, letterId: null, nodeId: null }),
      secretProjectIds: [PROJ_HIDDEN],
    });
    expect(await secretBg.record(ROW_ID)).toBeNull();
    // При выключенном фичефлаге registries — fail-closed (SEC-6).
    const { provider: disabled } = makeProvider({ flagEnabled: false });
    expect(await disabled.record(ROW_ID, { unrestricted: true })).toBeNull();
    expect(
      await disabled.rowsInScope(REG_ID, 'all', {
        hostKind: 'project',
        hostId: PROJ_A,
        projectId: null,
        nodeId: null,
      }),
    ).toEqual([]);
    // Честный квантор (`unrestricted: true`) читает любую активную строку реестра.
    expect(await provider.record(ROW_ID, { unrestricted: true })).toMatchObject({ id: ROW_ID });

    const withActor = await provider.record(ROW_ID, { actor });
    expect(withActor?.id).toBe(ROW_ID);

    const { provider: noRow } = makeProvider({ rowById: null });
    expect(await noRow.record(ROW_ID, { actor })).toBeNull();

    const { provider: noView } = makeProvider({ canView: false });
    expect(await noView.record(ROW_ID, { actor })).toBeNull();

    const { provider: hiddenCtx } = makeProvider({ rowVisible: false });
    expect(await hiddenCtx.record(ROW_ID, { actor })).toBeNull();
  });

  it('rowsInScope: пустой или недоступный реестр возвращает []', async () => {
    const { provider: noReg } = makeProvider({ registry: null });
    const ctxProj = { hostKind: 'project' as const, hostId: PROJ_A, projectId: null, nodeId: null };
    expect(await noReg.rowsInScope(REG_ID, 'all', ctxProj)).toEqual([]);

    const { provider: noView } = makeProvider({ canView: false });
    expect(await noView.rowsInScope(REG_ID, 'all', ctxProj, { actor })).toEqual([]);
  });

  it('rowsInScope: правильно формирует запрос для scope self/folder/project и отсекает неизвестный контекст', async () => {
    const { provider, rows } = makeProvider();
    const mk = (
      hostKind: 'task' | 'letter' | 'node' | 'project' | 'registry_row',
      hostId: string,
      projectId: string | null = null,
      nodeId: string | null = null,
    ) => ({ hostKind, hostId, projectId, nodeId });

    await provider.rowsInScope(REG_ID, 'self', mk('task', TASK_ID));
    expect(rows.findActiveInScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ registryId: REG_ID, taskId: TASK_ID }),
      undefined,
    );

    await provider.rowsInScope(REG_ID, 'self', mk('letter', LETTER_ID));
    expect(rows.findActiveInScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ letterId: LETTER_ID }),
      undefined,
    );

    await provider.rowsInScope(REG_ID, 'self', mk('node', NODE_ID));
    await provider.rowsInScope(REG_ID, 'self', mk('project', PROJ_A));
    expect(await provider.rowsInScope(REG_ID, 'self', mk('registry_row', ROW_ID))).toEqual([]);

    expect(await provider.rowsInScope(REG_ID, 'folder', mk('task', TASK_ID, null, null))).toEqual(
      [],
    );
    await provider.rowsInScope(REG_ID, 'folder', mk('task', TASK_ID, null, NODE_ID));
    expect(rows.findActiveInScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ nodeId: NODE_ID }),
      undefined,
    );

    expect(await provider.rowsInScope(REG_ID, 'project', mk('task', TASK_ID, null, null))).toEqual(
      [],
    );
    await provider.rowsInScope(REG_ID, 'project', mk('project', PROJ_A));
    expect(rows.findActiveInScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: PROJ_A }),
      undefined,
    );
  });

  it('rowsInScope: фильтрует скрытые проекты/задачи для актора и чужие проекты в фоновом режиме', async () => {
    const own = makeRow({ id: 'r1', projectId: PROJ_A, taskId: TASK_ID, nodeId: null });
    const portalWide = makeRow({ id: 'r2', projectId: null, taskId: null, nodeId: null });
    const hiddenProj = makeRow({ id: 'r3', projectId: PROJ_HIDDEN, taskId: null, nodeId: null });
    const hiddenTask = makeRow({ id: 'r4', projectId: PROJ_A, taskId: TASK_HIDDEN, nodeId: null });
    const ownProjOnly = makeRow({ id: 'r5', projectId: PROJ_A, taskId: null, nodeId: null });
    const folderRow = makeRow({ id: 'r6', projectId: PROJ_A, taskId: null, nodeId: NODE_ID });
    const { provider } = makeProvider({
      // findActiveInScope вызывается в порядке desc (свежие первыми), затем реверсируется в asc.
      rowsList: [folderRow, ownProjOnly, hiddenTask, hiddenProj, portalWide, own],
      hiddenProjectIds: [PROJ_HIDDEN],
      hiddenTaskIds: [TASK_HIDDEN],
    });
    const ctxProj = { hostKind: 'project' as const, hostId: PROJ_A, projectId: null, nodeId: null };

    const forActor = await provider.rowsInScope(REG_ID, 'all', ctxProj, { actor });
    expect(forActor.map((r) => r.id)).toEqual(['r1', 'r2', 'r5', 'r6']);

    const background = await provider.rowsInScope(REG_ID, 'all', ctxProj);
    // Без актора (фоновый пересчёт): только строки без taskId/letterId/nodeId и не из чужого проекта.
    expect(background.map((r) => r.id)).toEqual(['r2', 'r5']);

    const honest = await provider.rowsInScope(REG_ID, 'all', ctxProj, { unrestricted: true });
    expect(honest.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);

    // isolateHostProject в честном кванторе отсекает чужие проекты и строки с taskId/letterId/nodeId при scope='all'.
    const isolated = await provider.rowsInScope(REG_ID, 'all', ctxProj, {
      unrestricted: true,
      isolateHostProject: true,
    });
    expect(isolated.map((r) => r.id)).toEqual(['r2', 'r5']);

    // W11-1 + W12-1: при scope='project'/'folder' и scope='self' на project/node режет чужой проект (r3) и скрытые задачи (r4).
    const projScope = await provider.rowsInScope(REG_ID, 'project', ctxProj, {
      unrestricted: true,
      isolateHostProject: true,
    });
    expect(projScope.map((r) => r.id)).toEqual(['r1', 'r2', 'r5', 'r6']);
    const selfProjScope = await provider.rowsInScope(REG_ID, 'self', ctxProj, {
      unrestricted: true,
      isolateHostProject: true,
    });
    expect(selfProjScope.map((r) => r.id)).toEqual(['r1', 'r2', 'r5', 'r6']);
    const ctxNode = { hostKind: 'node' as const, hostId: NODE_ID, projectId: PROJ_A, nodeId: null };
    const selfNodeScope = await provider.rowsInScope(REG_ID, 'self', ctxNode, {
      unrestricted: true,
      isolateHostProject: true,
    });
    expect(selfNodeScope.map((r) => r.id)).toEqual(['r1', 'r2', 'r5', 'r6']);
  });

  it('record без актора: своя строка задачи в том же секретном проекте читается, из чужого — нет (#557)', async () => {
    const secretRow = makeRow({ id: 'r-sec', projectId: PROJ_HIDDEN, taskId: TASK_ID });
    const { provider } = makeProvider({ rowById: secretRow, secretProjectIds: [PROJ_HIDDEN] });
    // Хост — та же задача в том же секретном проекте: фоновая материализация разрешена.
    const own = await provider.record('r-sec', {
      refHost: { kind: 'task', id: TASK_ID, projectId: PROJ_HIDDEN, nodeId: NODE_ID },
    });
    expect(own?.id).toBe('r-sec');
    // Хост из другого проекта или письмо — секретный проект закрыт.
    const foreign = await provider.record('r-sec', {
      refHost: { kind: 'task', id: TASK_ID, projectId: PROJ_A, nodeId: NODE_ID },
    });
    expect(foreign).toBeNull();
    const withoutHost = await provider.record('r-sec');
    expect(withoutHost).toBeNull();
  });

  it('folderIndicatorRows: извлекает number строки из titleFieldId реестра (#557)', async () => {
    const reg = { ...makeRegistry(), titleFieldId: FIELD_ID };
    const row = makeRow({
      id: 'r-num',
      projectId: PROJ_A,
      nodeId: NODE_ID,
      taskId: null,
      customFields: { [FIELD_ID]: 'ИНВ-12-3' } as never,
    });
    const { provider } = makeProvider({ registry: reg, rowsList: [row] });
    const list = await provider.folderIndicatorRows(REG_ID, PROJ_A, NODE_ID, new Set());
    expect(list).toHaveLength(1);
    expect(list[0]!.number).toBe('ИНВ-12-3');
  });
});
