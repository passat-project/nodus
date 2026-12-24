import { describe, expect, it, vi } from 'vitest';
import type { FolderIndicatorDef, NodeKind, ProjectTypeRole } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FolderIndicatorRecalcService } from '../indicators/folder-indicator-recalc.service.js';
import { ProjectRoleResolverService } from './project-role-resolver.service.js';

const PROJ = '00000000-0000-4000-8000-000000000001';
const TYPE = '00000000-0000-4000-8000-000000000002';
const FIELD = '00000000-0000-4000-8000-0000000000f1';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const ASSISTANT = '00000000-0000-4000-8000-0000000000a2';
const MEMBER = '00000000-0000-4000-8000-0000000000a3';
const NODE_1 = '00000000-0000-4000-8000-000000000101';
const NODE_2 = '00000000-0000-4000-8000-000000000102';
const KIND_ID = '00000000-0000-4000-8000-000000000201';
const IND_ID = '00000000-0000-4000-8000-000000000301';
const ACTOR_ID = '00000000-0000-4000-8000-000000000999';

function makeRoleResolver(opts: {
  activeIds: string[];
  participants: { userId: string; source: string }[];
}) {
  const role: ProjectTypeRole = {
    id: 'r1',
    fieldId: FIELD,
    name: 'Инженер',
    source: { kind: 'none' },
    showInForm: true,
  };
  const projects = {
    findById: vi.fn(async () => ({
      id: PROJ,
      typeId: TYPE,
      managerId: MANAGER,
      visibility: 'open',
      customFields: {},
    })),
  };
  const projectTypes = {
    findById: vi.fn(async () => ({ id: TYPE, roles: [role] })),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => opts.participants),
  };
  const activeSet = new Set(opts.activeIds);
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: readonly string[]) =>
      ids.filter((id) => activeSet.has(id)),
    ),
  };
  return new ProjectRoleResolverService(
    projects as never,
    projectTypes as never,
    participants as never,
    profiles as never,
    { headsOf: vi.fn(async () => new Map()) } as never,
  );
}

describe('ProjectRoleResolverService.resolveActiveFallbackUserId', () => {
  it('выбирает активного руководителя, иначе активного помощника, иначе null', async () => {
    // Руководитель активен → возвращается он.
    const withActiveManager = makeRoleResolver({
      activeIds: [MANAGER, ASSISTANT],
      participants: [
        { userId: MANAGER, source: 'manager' },
        { userId: ASSISTANT, source: 'assistant' },
      ],
    });
    await expect(withActiveManager.resolveForProject(PROJ, FIELD)).resolves.toEqual({
      userId: null,
      roleName: 'Инженер',
      fallbackToManager: true,
      effectiveUserId: MANAGER,
    });

    // Руководитель уволен/неактивен → переходит на активного помощника.
    const withAssistantFallback = makeRoleResolver({
      activeIds: [ASSISTANT, MEMBER],
      participants: [
        { userId: MANAGER, source: 'manager' },
        { userId: MEMBER, source: 'member' },
        { userId: ASSISTANT, source: 'assistant' },
      ],
    });
    await expect(withAssistantFallback.resolveForProject(PROJ, FIELD)).resolves.toEqual({
      userId: null,
      roleName: 'Инженер',
      fallbackToManager: true,
      effectiveUserId: ASSISTANT,
    });

    // Оба неактивны → null.
    const nobodyActive = makeRoleResolver({
      activeIds: [MEMBER],
      participants: [
        { userId: MANAGER, source: 'manager' },
        { userId: ASSISTANT, source: 'assistant' },
        { userId: MEMBER, source: 'member' },
      ],
    });
    await expect(nobodyActive.resolveForProject(PROJ, FIELD)).resolves.toEqual({
      userId: null,
      roleName: 'Инженер',
      fallbackToManager: true,
      effectiveUserId: null,
    });
  });
});

describe('FolderIndicatorRecalcService.prefetchStageData и recalcNodes', () => {
  it('переиспользует предзагруженные справочники стадий, определений и кэш видов папок в пачке', async () => {
    const ind: FolderIndicatorDef = {
      id: IND_ID,
      kind: 'summary',
      name: 'Открытых задач',
      showInTree: true,
      source: { kind: 'folder_tasks', typeIds: [] },
      where: [],
      aggregate: { fn: 'count' },
    };
    const kind = {
      id: KIND_ID,
      name: 'Папка',
      indicators: [ind],
      actions: [],
    } as unknown as NodeKind;

    const nodes = {
      lockStructure: vi.fn(async () => ({ id: PROJ })),
      lockNode: vi.fn<(tx: unknown, projectId: string, nodeId: string) => Promise<void>>(
        async () => undefined,
      ),
      findInProject: vi.fn(async (_p: string, nodeId: string) => ({
        id: nodeId,
        kindId: KIND_ID,
        indicatorValues: {},
      })),
      update: vi.fn(async () => undefined),
    };
    const kinds = { findById: vi.fn(async () => kind) };
    const projects = { findById: vi.fn(async () => ({ id: PROJ, visibility: 'open' })) };
    const participants = { rowsOfProject: vi.fn(async () => []) };
    const writer = { lockNode: vi.fn(async () => undefined) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const registry = { definitions: vi.fn(async () => []) };
    const taskValues = { folderIndicatorTasks: vi.fn(async () => [{ id: 't-1' }]) };
    const catalog = {
      liveStageFlags: vi.fn(async () => []),
      stagesCatalog: vi.fn(async () => []),
    };
    const workflowBridge = { predicatePasses: vi.fn(() => true) };

    const service = new FolderIndicatorRecalcService(
      nodes as never,
      kinds as never,
      projects as never,
      participants as never,
      writer as never,
      eventBus as never,
      registry as never,
      taskValues as never,
      catalog as never,
      workflowBridge as never,
    );

    const stageData = await service.prefetchStageData();
    expect(catalog.liveStageFlags).toHaveBeenCalledTimes(1);
    expect(catalog.stagesCatalog).toHaveBeenCalledTimes(1);

    const tx = {} as TransactionClient;
    await service.recalcNodes(tx, PROJ, [NODE_2, NODE_1, NODE_1], ACTOR_ID, stageData);

    // Структура блокируется один раз на всю пачку, а папки идут в отсортированном порядке.
    expect(nodes.lockStructure).toHaveBeenCalledTimes(1);
    expect(writer.lockNode).not.toHaveBeenCalled();
    expect(nodes.lockNode.mock.calls.map((c) => c[2])).toEqual([NODE_1, NODE_2]);

    // Справочники стадий, определений и вид папки читаются без дублирования на вторую папку.
    expect(catalog.liveStageFlags).toHaveBeenCalledTimes(1);
    expect(catalog.stagesCatalog).toHaveBeenCalledTimes(1);
    expect(registry.definitions).toHaveBeenCalledTimes(1);
    expect(kinds.findById).toHaveBeenCalledTimes(1);
    expect(nodes.update).toHaveBeenCalledTimes(2);
  });
});
