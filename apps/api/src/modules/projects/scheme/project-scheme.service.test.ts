import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  PROJECT_EVENTS,
  type AuthUser,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import { ProjectSchemeService } from './project-scheme.service.js';

/**
 * Тесты сервиса схемы идущего проекта (#38 п.15–16, п.18, п.23):
 * - права правки: `project.setup.manage` или руководитель проекта (помощнику 403);
 * - защита пройденных/сработавших карточек и связей (409 `PROJECT_SCHEME_PASSED_LOCKED`);
 * - событие `project.scheme_updated` с причиной;
 * - превью стартовых работ (`previewStartWorks`).
 */

const PROJ = '00000000-0000-4000-8000-000000000001';
const TYPE = '00000000-0000-4000-8000-000000000002';
const WF = '00000000-0000-4000-8000-000000000003';
const ST1 = '00000000-0000-4000-8000-000000000004';
const TASK_TYPE = '00000000-0000-4000-8000-000000000005';
const MANAGER = '00000000-0000-4000-8000-0000000000a1';
const ASSISTANT = '00000000-0000-4000-8000-0000000000a2';
const ADMIN = '00000000-0000-4000-8000-0000000000a3';

function user(id: string, permissions: string[] = []): AuthUser {
  return { id, email: `${id}@nodus.by`, displayName: id, permissions };
}

function makeCard(id: string, name = 'Работа') {
  return {
    id,
    areaId: null,
    typeId: TASK_TYPE,
    name,
    title: { kind: 'literal' as const, value: name },
    description: null,
    fields: [],
    deadline: { kind: 'workdays' as const, days: 3 },
    assignee: { kind: 'project_role' as const, role: 'manager' as const },
    createdBy: 'scheme' as const,
    quantity: { kind: 'single' as const },
    place: 'area_folder' as const,
    joinMode: 'all' as const,
    condition: null,
    enabled: true,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
  };
}

function makeService(
  opts: {
    scheme?: ProjectSchemeDocument;
    firedEdgeIds?: string[];
    tasks?: unknown[];
  } = {},
) {
  const scheme: ProjectSchemeDocument = opts.scheme ?? {
    areas: [],
    cards: [makeCard('c1', 'Старт'), makeCard('c2', 'Финиш')],
    edges: [
      {
        id: 'e1',
        source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
        target: { kind: 'card', cardId: 'c2' },
        mode: 'auto',
        enabled: true,
      },
    ],
    milestones: [],
  };
  const projectRow = {
    id: PROJ,
    name: 'Проект 1',
    typeId: TYPE,
    workflowId: WF,
    stageId: ST1,
    managerId: MANAGER,
    assistantIds: [ASSISTANT],
    visibility: 'open',
    archivedAt: null,
    folderTreeJson: null,
    schemeJson: scheme,
    customFields: {},
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const projects = {
    lockForUpdate: vi.fn(async () => projectRow),
    findById: vi.fn(async () => projectRow),
    update: vi.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) => {
      if (patch.schemeJson) projectRow.schemeJson = patch.schemeJson as ProjectSchemeDocument;
      return projectRow;
    }),
  };
  const projectsService = { assertVisible: vi.fn(async () => projectRow) };
  const types = {
    findById: vi.fn(async () => ({ id: TYPE, name: 'Тип 1', roles: [], scheme })),
  };
  const nodes = { listByProject: vi.fn(async () => []) };
  const nodeKinds = { list: vi.fn(async () => []) };
  const participants = {
    rowsOfProject: vi.fn(async () => [{ userId: MANAGER, source: 'manager' }]),
  };
  const roleResolver = { resolveForTypePreview: vi.fn(async () => MANAGER) };
  const profiles = { findRefs: vi.fn(async () => [{ id: MANAGER, displayName: 'Руководитель' }]) };
  const customFields = { definitions: vi.fn(async () => []) };
  const workflowBridge = {
    getProjectInstanceWorkflow: vi.fn(async () => ({
      id: WF,
      typeIds: [],
      version: 1,
      publishedAt: null,
      publishedBy: null,
      document: {
        stages: [
          {
            id: ST1,
            name: 'Старт',
            color: 'info',
            systemState: 'active',
            outcome: null,
            isInitial: true,
            sortOrder: 0,
          },
        ],
        transitions: [],
        actions: [],
      },
      stageEntityCounts: {},
    })),
    passedStageIdsOfProject: vi.fn(async () => []),
    firedSchemeEdgeIds: vi.fn(async () => opts.firedEdgeIds ?? []),
  };
  const taskOrigins = { projectSchemeTasks: vi.fn(async () => opts.tasks ?? []) };
  const catalog = {
    typeById: vi.fn(async () => ({
      id: TASK_TYPE,
      name: 'Тип задачи',
      category: 'task',
      archivedAt: null,
      workflowId: 'wf-task',
      config: {
        creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: true },
      },
    })),
    liveStages: vi.fn(async () => []),
    workflowButtonsOf: vi.fn(async () => ({ transitionIds: [], actionIds: [] })),
    canUseTaskTypeInScheme: vi.fn(async () => true),
  };

  const service = new ProjectSchemeService(
    txRunner as never,
    projectsService as never,
    projects as never,
    types as never,
    nodes as never,
    nodeKinds as never,
    participants as never,
    roleResolver as never,
    eventBus as never,
    workflowBridge as never,
    customFields as never,
    profiles as never,
    taskOrigins as never,
    catalog as never,
  );
  return { service, eventBus, projects };
}

describe('ProjectSchemeService (#38 п.15–16)', () => {
  it('права правки: РП и project.setup.manage могут править, помощник получает 403', async () => {
    const { service } = makeService();
    const forManager = await service.getInstanceScheme(user(MANAGER), PROJ);
    expect(forManager.canEdit).toBe(true);

    const forAdmin = await service.getInstanceScheme(
      user(ADMIN, [Permission.PROJECT_SETUP_MANAGE]),
      PROJ,
    );
    expect(forAdmin.canEdit).toBe(true);

    const forAssistant = await service.getInstanceScheme(user(ASSISTANT), PROJ);
    expect(forAssistant.canEdit).toBe(false);

    await expect(
      service.updateInstanceScheme(user(ASSISTANT), PROJ, {
        reason: 'Попытка помощника',
        scheme: { areas: [], cards: [], edges: [], milestones: [] },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('удаление или подмена source/target/mode сработавшей связи отклоняется с 409 PROJECT_SCHEME_PASSED_LOCKED', async () => {
    const { service } = makeService({ firedEdgeIds: ['e1'] });
    await expect(
      service.updateInstanceScheme(user(MANAGER), PROJ, {
        reason: 'Попытка удалить сработавшую связь',
        scheme: { areas: [], cards: [makeCard('c1'), makeCard('c2')], edges: [], milestones: [] },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED, httpStatus: 409 });

    await expect(
      service.updateInstanceScheme(user(MANAGER), PROJ, {
        reason: 'Попытка подменить цель сработавшей связи',
        scheme: {
          areas: [],
          cards: [makeCard('c1'), makeCard('c2')],
          edges: [
            {
              id: 'e1',
              mode: 'auto',
              source: { kind: 'card', cardId: 'c2', trigger: 'completed' },
              target: { kind: 'card', cardId: 'c1' },
              enabled: true,
            },
          ],
          milestones: [],
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED, httpStatus: 409 });
  });

  it('успешное сохранение правки будущей схемы пишет событие SCHEME_UPDATED с причиной', async () => {
    const { service, eventBus } = makeService();
    await service.updateInstanceScheme(user(MANAGER), PROJ, {
      reason: 'Упростили порядок работ по запросу заказчика',
      scheme: { areas: [], cards: [makeCard('c1'), makeCard('c2')], edges: [], milestones: [] },
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.SCHEME_UPDATED,
      expect.objectContaining({
        projectId: PROJ,
        reason: 'Упростили порядок работ по запросу заказчика',
      }),
      expect.objectContaining({ actorId: MANAGER }),
    );
  });

  it('previewStartWorks требует PROJECT_CREATE без projectId и возвращает стартовые карточки', async () => {
    const { service } = makeService();
    await expect(
      service.previewStartWorks(user(MANAGER), { typeId: TYPE, folders: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const preview = await service.previewStartWorks(user(MANAGER, [Permission.PROJECT_CREATE]), {
      typeId: TYPE,
      folders: [],
    });
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({
      cardId: 'c1',
      title: 'Старт',
      defaultAssignee: { id: MANAGER, name: 'Руководитель' },
      assigneeRequired: false,
    });
    expect(preview.items[0]!.defaultDeadline).toBeTruthy();
  });
});
